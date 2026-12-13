//go:build linux

package storage_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/Parsa-Emami/Privattice/internal/inventory"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)
func c16Read(t *testing.T,name string)[]byte{
	t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C16",name));if err!=nil{t.Fatal(err)};return b
}
func TestC16FixtureHashes(t *testing.T){
	var m fixtureManifest;if err:=json.Unmarshal(c16Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
	if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=2{t.Fatal("manifest")}
	for _,f:=range m.Fixtures{d:=sha256.Sum256(c16Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture hash")}}
}
func TestC16ExplicitPrecedenceAndRestart(t *testing.T){
	ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data")
	store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer func(){_=store.Close(ctx)}()
	var seed inventory.CommitRequest;if err:=json.Unmarshal(c16Read(t,"commit-conflicting.json"),&seed);err!=nil{t.Fatal(err)}
	save:=func(req inventory.CommitRequest)inventory.SnapshotReference{
		t.Helper();receipt,err:=inventory.CommitRevision(ctx,store,req);if err!=nil{t.Fatal(err)}
		return inventory.SnapshotReference{SnapshotID:receipt.SnapshotID,SnapshotSHA256:receipt.SnapshotSHA256}
	}
	tie:=save(seed)
	q:=inventory.ResolutionRequest{SchemaVersion:1,TenantID:seed.Snapshot.TenantID,From:"group:finance",To:"resource:payroll",Permission:"read",PolicyVersion:inventory.PrecedenceVersion,SourcePrecedence:[]string{"synthetic-iam"},Snapshots:[]inventory.SnapshotReference{tie}}
	unresolved,err:=inventory.ResolveGrant(ctx,store,q)
	if err!=nil||unresolved.Status!="unresolved"||unresolved.Reason!="TOP_SOURCE_CONFLICT"||unresolved.PreferredEffect!=""||len(unresolved.Evidence)!=2{t.Fatalf("tie %#v %v",unresolved,err)}
	// Separate source snapshots preserve the contract binding every assertion
	// to its own snapshot source. Retain both original effects.
	allow:=seed;allow.RequestID="c16-allow";allow.Snapshot.SnapshotID="snapshot-c16-allow";allow.Snapshot.Relationships=allow.Snapshot.Relationships[:2]
	a:=save(allow)
	var deny inventory.CommitRequest;if err:=json.Unmarshal(c16Read(t,"commit-conflicting.json"),&deny);err!=nil{t.Fatal(err)}
	deny.RequestID="c16-deny";deny.Snapshot.SnapshotID="snapshot-c16-deny";deny.Snapshot.Source.SourceID="synthetic-secondary";deny.Snapshot.Relationships=deny.Snapshot.Relationships[2:]
	deny.Snapshot.Relationships[0].Provenance.SourceID="synthetic-secondary"
	d:=save(deny)
	q.Snapshots=[]inventory.SnapshotReference{a,d};q.SourcePrecedence=[]string{"synthetic-secondary","synthetic-iam"}
	before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
	resolved,err:=inventory.ResolveGrant(ctx,store,q)
	if err!=nil||resolved.Status!="preferred"||resolved.Reason!="EXPLICIT_SOURCE_PRECEDENCE"||resolved.PreferredEffect!="deny"||resolved.PreferredSource!="synthetic-secondary"||len(resolved.Evidence)!=2||resolved.AuthorizationDecision||resolved.InventoryMutated{t.Fatalf("resolved %#v %v",resolved,err)}
	if resolved.Evidence[0].Assertion.Provenance.RecordRef!="acl/acl-002"||resolved.Evidence[1].Assertion.Provenance.RecordRef!="acl/acl-001"{t.Fatal("lost source evidence")}
	q.Snapshots=[]inventory.SnapshotReference{d,a}
	reordered,err:=inventory.ResolveGrant(ctx,store,q);if err!=nil||!reflect.DeepEqual(resolved,reordered){t.Fatal("input order changed resolution")}
	if err:=store.Close(ctx);err!=nil{t.Fatal(err)};store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	recovered,err:=inventory.ResolveGrant(ctx,store,q);if err!=nil||!reflect.DeepEqual(resolved,recovered){t.Fatal("restart changed resolution")}
	q.SourcePrecedence=[]string{"synthetic-iam","synthetic-secondary"}
	reverse,err:=inventory.ResolveGrant(ctx,store,q);if err!=nil||reverse.PreferredEffect!="allow"||reverse.ResolutionSHA256==resolved.ResolutionSHA256{t.Fatal("policy change not reflected")}
	after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!reflect.DeepEqual(before,after){t.Fatal("resolution mutated inventory")}
}
func TestC16MissingMalformedAndUnavailable(t *testing.T){
	ctx:=context.Background();store,err:=storage.OpenFileStore(filepath.Join(t.TempDir(),"data"));if err!=nil{t.Fatal(err)};defer store.Close(ctx)
	var req inventory.CommitRequest;if err:=json.Unmarshal(c16Read(t,"commit-conflicting.json"),&req);err!=nil{t.Fatal(err)}
	receipt,err:=inventory.CommitRevision(ctx,store,req);if err!=nil{t.Fatal(err)}
	q:=inventory.ResolutionRequest{SchemaVersion:1,TenantID:req.Snapshot.TenantID,From:"group:finance",To:"resource:payroll",Permission:"read",PolicyVersion:inventory.PrecedenceVersion,SourcePrecedence:[]string{"synthetic-iam"},Snapshots:[]inventory.SnapshotReference{{SnapshotID:receipt.SnapshotID,SnapshotSHA256:receipt.SnapshotSHA256}}}
	check:=func(v inventory.ResolutionRequest,code string){t.Helper();out,err:=inventory.ResolveGrant(ctx,store,v);if err==nil||err.Error()!=code||out.SchemaVersion!=0{t.Fatalf("%s: %#v %v",code,out,err)}}
	bad:=q;bad.SourcePrecedence=nil;check(bad,"RESOLUTION_LIMIT")
	bad=q;bad.SourcePrecedence=[]string{"synthetic-iam","synthetic-iam"};check(bad,"RESOLUTION_INVALID_PRECEDENCE")
	bad=q;bad.SourcePrecedence=[]string{"unknown"};check(bad,"RESOLUTION_SOURCE_UNRANKED")
	bad=q;bad.SourcePrecedence=[]string{"synthetic-iam","missing"};check(bad,"RESOLUTION_SOURCE_UNAVAILABLE")
	bad=q;bad.Permission="unrelated";check(bad,"RESOLUTION_NO_ASSERTIONS")
	bad=q;bad.Snapshots=append([]inventory.SnapshotReference(nil),q.Snapshots...);bad.Snapshots[0].SnapshotSHA256="sha256:"+strings.Repeat("a",64);check(bad,"RESOLUTION_SOURCE_MISMATCH")
	bad=q;bad.TenantID="tenant:other";if _,err:=inventory.ResolveGrant(ctx,store,bad);!errors.Is(err,storage.ErrNotFound){t.Fatal("cross tenant source accepted")}
	if _,err:=inventory.ResolveGrant(ctx,nil,q);err==nil||err.Error()!="RESOLUTION_STORAGE_UNAVAILABLE"{t.Fatal("nil provider accepted")}
	var malformed inventory.CommitRequest;if err:=json.Unmarshal(c16Read(t,"commit-missing-provenance.json"),&malformed);err!=nil{t.Fatal(err)}
	if _,err:=inventory.CommitRevision(ctx,store,malformed);err==nil{t.Fatal("malformed source committed")}
	cancelled,cancel:=context.WithCancel(ctx);cancel();if _,err:=inventory.ResolveGrant(cancelled,store,q);!errors.Is(err,context.Canceled){t.Fatal("cancel accepted")}
	if err:=store.Close(ctx);err!=nil{t.Fatal(err)}
	if _,err:=inventory.ResolveGrant(ctx,store,q);err==nil{t.Fatal("closed provider accepted")}
}
