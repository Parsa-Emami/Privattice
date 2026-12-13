//go:build linux

package storage_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/Parsa-Emami/Privattice/internal/inventory"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)

func c10Read(t *testing.T,name string)[]byte{
	t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C10",name));if err!=nil{t.Fatal(err)};return b
}

func TestC10FixtureHashes(t *testing.T){
	var m fixtureManifest
	if err:=json.Unmarshal(c10Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
	if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=2{t.Fatal("invalid manifest")}
	for _,f:=range m.Fixtures{sum:=sha256.Sum256(c10Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(sum[:])||f.License!="Apache-2.0"{t.Fatalf("fixture: %s",f.ID)}}
}

func TestC10RepositoryCommitsWholeSnapshotAndRejectsPartial(t *testing.T){
	ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data")
	store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	defer func(){_ = store.Close(ctx)}()
	req,err:=storage.DecodeCommitRequest(bytes.NewReader(c10Read(t,"commit-conflicting.json")));if err!=nil{t.Fatal(err)}
	first,err:=inventory.CommitRevision(ctx,store,req);if err!=nil||!first.Persisted||first.GraphProjectionCreated||first.Revision!=1{t.Fatalf("commit: %#v %v",first,err)}
	bad,err:=storage.DecodeCommitRequest(bytes.NewReader(c10Read(t,"commit-missing-provenance.json")));if err!=nil{t.Fatal(err)}
	if _,err:=inventory.CommitRevision(ctx,store,bad);err==nil{t.Fatal("invalid revision committed")}
	if _,err:=store.Load(ctx,bad.Snapshot.TenantID,bad.Snapshot.SnapshotID);!errors.Is(err,storage.ErrNotFound){t.Fatalf("invalid revision visible: %v",err)}
	if err:=store.Close(ctx);err!=nil{t.Fatal(err)}
	store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	loaded,err:=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID)
	if err!=nil||!reflect.DeepEqual(loaded.Snapshot,req.Snapshot)||loaded.Commit.SnapshotSHA256!=first.SnapshotSHA256{t.Fatalf("partial recovery: %v",err)}
	replay,err:=inventory.CommitRevision(ctx,store,req)
	if err!=nil||!replay.Replayed||replay.Revision!=first.Revision||replay.SnapshotSHA256!=first.SnapshotSHA256{t.Fatalf("replay: %#v %v",replay,err)}
	_,inspection,issues:=inventory.NormalizeAndInspect(ctx,loaded.Snapshot)
	if len(issues)!=0||len(inspection.Assertions)!=3||inspection.ConflictGroupCount!=1||inspection.AuthorizationDecision{t.Fatal("source assertions not preserved")}
}
