//go:build linux

package storage

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"syscall"
	"testing"
	"time"

	"github.com/Parsa-Emami/Privattice/internal/inventory"
)

func c10Next(t *testing.T) CommitRequest {
	t.Helper()
	raw,err:=os.ReadFile("../../tests/fixtures/privattice/C10/commit-conflicting.json")
	if err!=nil{t.Fatal(err)}
	req,err:=DecodeCommitRequest(bytes.NewReader(raw))
	if err!=nil{t.Fatal(err)}
	return req
}

func TestC10KillWriterHelper(t *testing.T) {
	if os.Getenv("PRIVATTICE_C10_TEST_HELPER")!="1"{return}
	root,point:=os.Getenv("PRIVATTICE_C10_TEST_ROOT"),os.Getenv("PRIVATTICE_C10_TEST_POINT")
	store,err:=openFileStore(root,2,func(current string)error{
		if current==point{if err:=syscall.Kill(os.Getpid(),syscall.SIGKILL);err!=nil{os.Exit(80)}}
		return nil
	})
	if err!=nil{t.Fatal(err)}
	_,_=inventory.CommitRevision(context.Background(),store,c10Next(t))
	t.Fatal("crash boundary was not reached")
}

func TestC10KillWriterPreservesCompletePriorOrNewRevision(t *testing.T) {
	ctx:=context.Background()
	for _,point:=range []string{"snapshot.write.partial","after_object_publish","manifest.write.partial","before_manifest_rename","after_manifest_publish"}{
		t.Run(point,func(t *testing.T){
			root:=filepath.Join(t.TempDir(),"data")
			store,err:=OpenFileStore(root);if err!=nil{t.Fatal(err)}
			prior:=fixtureCommitRequest(t)
			first,err:=inventory.CommitRevision(ctx,store,prior);if err!=nil{t.Fatal(err)}
			previous,err:=store.Load(ctx,prior.Snapshot.TenantID,prior.Snapshot.SnapshotID);if err!=nil{t.Fatal(err)}
			if err:=store.Close(ctx);err!=nil{t.Fatal(err)}
			killCtx,cancel:=context.WithTimeout(ctx,10*time.Second);defer cancel()
			command:=exec.CommandContext(killCtx,os.Args[0],"-test.run=^TestC10KillWriterHelper$")
			command.Env=append(os.Environ(),"PRIVATTICE_C10_TEST_HELPER=1","PRIVATTICE_C10_TEST_ROOT="+root,"PRIVATTICE_C10_TEST_POINT="+point)
			err=command.Run()
			var exit *exec.ExitError
			if killCtx.Err()!=nil||!errors.As(err,&exit){t.Fatalf("unexpected child outcome: %v",err)}
			status,ok:=exit.Sys().(syscall.WaitStatus)
			if !ok||!status.Signaled()||status.Signal()!=syscall.SIGKILL{t.Fatalf("expected SIGKILL, got %v",err)}
			store,err=OpenFileStore(root);if err!=nil{t.Fatal(err)}
			defer store.Close(ctx)
			got,err:=store.Load(ctx,prior.Snapshot.TenantID,prior.Snapshot.SnapshotID)
			if err!=nil||!reflect.DeepEqual(previous,got){t.Fatalf("prior revision changed: %v",err)}
			next:=c10Next(t)
			loaded,err:=store.Load(ctx,next.Snapshot.TenantID,next.Snapshot.SnapshotID)
			if point=="after_manifest_publish"{
				if err!=nil||!reflect.DeepEqual(loaded.Snapshot,next.Snapshot)||loaded.Commit.Revision!=2{t.Fatalf("incomplete recovered revision: %#v %v",loaded,err)}
			}else if !errors.Is(err,ErrNotFound){t.Fatalf("unpublished revision visible: %v",err)}
			result,err:=inventory.CommitRevision(ctx,store,next)
			if err!=nil||result.Revision!=2||result.Replayed!=(point=="after_manifest_publish"){t.Fatalf("retry: %#v %v",result,err)}
			replay,err:=inventory.CommitRevision(ctx,store,next)
			if err!=nil||!replay.Replayed||replay.Revision!=2||replay.SnapshotSHA256!=result.SnapshotSHA256{t.Fatalf("duplicate side effect: %#v %v",replay,err)}
			loaded,err=store.Load(ctx,next.Snapshot.TenantID,next.Snapshot.SnapshotID)
			if err!=nil||!reflect.DeepEqual(loaded.Snapshot,next.Snapshot)||loaded.Commit.GraphProjectionCreated||first.Revision!=1{t.Fatalf("incomplete final snapshot: %v",err)}
		})
	}
}

func TestC10VisibilityWaitsForDurableManifestAndResolvesLostAck(t *testing.T) {
	ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data")
	renamed:=make(chan struct{});release:=make(chan struct{});calls:=0
	store,err:=openFileStore(root,2,func(point string)error{
		if point=="after_manifest_publish"{calls++;if calls==2{close(renamed);<-release;return syscall.ENOSPC}}
		return nil
	});if err!=nil{t.Fatal(err)}
	defer store.Close(ctx)
	prior:=fixtureCommitRequest(t);first,err:=inventory.CommitRevision(ctx,store,prior);if err!=nil{t.Fatal(err)}
	next:=c10Next(t);done:=make(chan error,1)
	go func(){_,err:=inventory.CommitRevision(ctx,store,next);done<-err}()
	select{case <-renamed:case <-time.After(5*time.Second):close(release);t.Fatal("rename boundary not reached")}
	old,oldErr:=store.Load(ctx,prior.Snapshot.TenantID,prior.Snapshot.SnapshotID)
	_,newErr:=store.Load(ctx,next.Snapshot.TenantID,next.Snapshot.SnapshotID)
	close(release)
	if oldErr!=nil||old.Commit.Revision!=first.Revision||!errors.Is(newErr,ErrNotFound){t.Fatalf("unstable visibility: %v %v",oldErr,newErr)}
	if err:=<-done;!errors.Is(err,ErrCommitUncertain){t.Fatalf("missing uncertain result: %v",err)}
	if _,err:=store.Load(ctx,next.Snapshot.TenantID,next.Snapshot.SnapshotID);!errors.Is(err,ErrNotFound){t.Fatal("unflushed revision visible")}
	replay,err:=inventory.CommitRevision(ctx,store,next);if err!=nil||!replay.Replayed||replay.Revision!=2{t.Fatalf("lost ACK retry: %#v %v",replay,err)}
	got,err:=store.Load(ctx,next.Snapshot.TenantID,next.Snapshot.SnapshotID)
	if err!=nil||!reflect.DeepEqual(got.Snapshot,next.Snapshot){t.Fatalf("durable snapshot incomplete: %v",err)}
}

func TestC10DiskAndQuotaFailurePreservePriorRevision(t *testing.T) {
	ctx:=context.Background()
	for _,point:=range []string{"snapshot.write.partial","manifest.write.partial","quota"}{
		t.Run(point,func(t *testing.T){
			root:=filepath.Join(t.TempDir(),"data")
			prior:=fixtureCommitRequest(t)
			store,err:=OpenFileStore(root);if err!=nil{t.Fatal(err)}
			first,err:=inventory.CommitRevision(ctx,store,prior);if err!=nil{t.Fatal(err)}
			if err:=store.Close(ctx);err!=nil{t.Fatal(err)}
			before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
			limit:=MaxStoreBytes;if point=="quota"{limit=first.Bytes}
			store,err=openFileStoreWithLimit(root,2,func(current string)error{if current==point{return syscall.ENOSPC};return nil},limit);if err!=nil{t.Fatal(err)}
			next:=c10Next(t)
			_,err=inventory.CommitRevision(ctx,store,next)
			want:=error(syscall.ENOSPC);if point=="quota"{want=ErrCapacity}
			if !errors.Is(err,want){t.Fatalf("expected %v, got %v",want,err)}
			if _,err:=store.Load(ctx,next.Snapshot.TenantID,next.Snapshot.SnapshotID);!errors.Is(err,ErrNotFound){t.Fatalf("partial visible: %v",err)}
			after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!bytes.Equal(before,after){t.Fatal("prior manifest changed")}
			if err:=store.Close(ctx);err!=nil{t.Fatal(err)}
			store,err=OpenFileStore(root);if err!=nil{t.Fatal(err)}
			defer store.Close(ctx)
			got,err:=store.Load(ctx,prior.Snapshot.TenantID,prior.Snapshot.SnapshotID)
			if err!=nil||got.Commit.SnapshotSHA256!=first.SnapshotSHA256{t.Fatalf("prior not recovered: %v",err)}
			result,err:=inventory.CommitRevision(ctx,store,next);if err!=nil||result.Revision!=2||result.Replayed{t.Fatalf("bounded retry: %#v %v",result,err)}
		})
	}
}
