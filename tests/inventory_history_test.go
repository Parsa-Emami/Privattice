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
 "testing"
 "github.com/Parsa-Emami/Privattice/internal/inventory"
 "github.com/Parsa-Emami/Privattice/internal/storage"
)
func c20Read(t *testing.T,name string)[]byte{t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C20",name));if err!=nil{t.Fatal(err)};return b}
func TestC20FixtureHashes(t *testing.T){
 var m fixtureManifest;if err:=json.Unmarshal(c20Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
 if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=2{t.Fatal("manifest")}
 for _,f:=range m.Fixtures{d:=sha256.Sum256(c20Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture digest")}}
}
func TestC20DurableHistoryAndInterruptedImport(t *testing.T){
 ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer func(){_=store.Close(ctx)}()
 var req inventory.CommitRequest;if err:=json.Unmarshal(c20Read(t,"commit-positive.json"),&req);err!=nil{t.Fatal(err)}
 receipt,err:=inventory.CommitRevision(ctx,store,req);if err!=nil{t.Fatal(err)}
 q:=inventory.HistoryRequest{SchemaVersion:1,TenantID:req.Snapshot.TenantID,Limit:1}
 first,err:=store.History(ctx,q);if err!=nil||len(first.Entries)!=1||first.Entries[0].SourceID!="synthetic-iam"||first.Entries[0].ObservedAt!=req.Snapshot.ObservedAt||len(first.Entries[0].MissingContext)!=3||first.Entries[0].SnapshotSHA256!=receipt.SnapshotSHA256||first.FailedAttemptsPersisted{t.Fatalf("history %#v %v",first,err)}
 before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
 req.RequestID="c20-interrupted";cancelled,cancel:=context.WithCancel(ctx);cancel()
 if _,err:=inventory.CommitRevision(cancelled,store,req);!errors.Is(err,context.Canceled){t.Fatal("cancelled import")}
 after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!reflect.DeepEqual(before,after){t.Fatal("cancelled import changed manifest")}
 bad:=req;bad.Snapshot.SchemaVersion=999;if _,err:=inventory.CommitRevision(ctx,store,bad);err==nil{t.Fatal("unsupported schema")}
 again,err:=store.History(ctx,q);if err!=nil||!reflect.DeepEqual(first,again){t.Fatal("failed import visible as commit")}
 if _,err:=inventory.CommitRevision(ctx,store,req);err!=nil{t.Fatal(err)}
 replay,err:=inventory.CommitRevision(ctx,store,req);if err!=nil||!replay.Replayed{t.Fatal("replay")}
 latest,err:=store.History(ctx,q);if err!=nil||len(latest.Entries)!=1||latest.Entries[0].OperationID!=req.RequestID||latest.NextBeforeRevision==0{t.Fatal("pagination")}
 q.BeforeRevision=int(latest.NextBeforeRevision);older,err:=store.History(ctx,q);if err!=nil||!reflect.DeepEqual(first,older){t.Fatal("older history")}
 q.BeforeRevision=0;if err:=store.Close(ctx);err!=nil{t.Fatal(err)};store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
 recovered,err:=store.History(ctx,q);if err!=nil||!reflect.DeepEqual(latest,recovered){t.Fatal("restart history")}
 q.TenantID="tenant:other";empty,err:=store.History(ctx,q);if err!=nil||len(empty.Entries)!=0{t.Fatal("tenant leak")}
}
func TestC20HistoryRejectsSymlinkObject(t *testing.T){
 ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer store.Close(ctx)
 var req inventory.CommitRequest;if err:=json.Unmarshal(c20Read(t,"commit-positive.json"),&req);err!=nil{t.Fatal(err)}
 c,err:=inventory.CommitRevision(ctx,store,req);if err!=nil{t.Fatal(err)}
 path:=filepath.Join(root,"objects",c.SnapshotSHA256[7:]+".json");outside:=filepath.Join(t.TempDir(),"outside.json")
 if err:=os.Rename(path,outside);err!=nil{t.Fatal(err)};if err:=os.Symlink(outside,path);err!=nil{t.Fatal(err)}
 q:=inventory.HistoryRequest{SchemaVersion:1,TenantID:req.Snapshot.TenantID,Limit:5}
 if result,err:=store.History(ctx,q);!errors.Is(err,storage.ErrCorrupt)||len(result.Entries)!=0{t.Fatal("symlink history accepted")}
}
