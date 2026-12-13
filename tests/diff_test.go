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
 "slices"
 "strings"
 "testing"
 "github.com/Parsa-Emami/Privattice/internal/inventory"
 "github.com/Parsa-Emami/Privattice/internal/storage"
)
func c18Read(t *testing.T,name string)[]byte{
 t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C18",name));if err!=nil{t.Fatal(err)};return b
}
func TestC18FixtureHashes(t *testing.T){
 var m fixtureManifest;if err:=json.Unmarshal(c18Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
 if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=2{t.Fatal("manifest")}
 for _,f:=range m.Fixtures{d:=sha256.Sum256(c18Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture hash")}}
}
func TestC18SemanticDiffReorderEvidenceAndRestart(t *testing.T){
 ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer func(){_=store.Close(ctx)}()
 seed:=func()inventory.CommitRequest{var req inventory.CommitRequest;if err:=json.Unmarshal(c18Read(t,"commit-conflicting.json"),&req);err!=nil{t.Fatal(err)};return req}
 save:=func(req inventory.CommitRequest)inventory.SnapshotReference{t.Helper();receipt,err:=inventory.CommitRevision(ctx,store,req);if err!=nil{t.Fatal(err)};return inventory.SnapshotReference{SnapshotID:receipt.SnapshotID,SnapshotSHA256:receipt.SnapshotSHA256}}
 a:=seed();old:=save(a)
 b:=seed();b.RequestID="c18-reorder";b.Snapshot.SnapshotID="snapshot-c18-reorder";slices.Reverse(b.Snapshot.Entities);slices.Reverse(b.Snapshot.Relationships);reordered:=save(b)
 q:=inventory.DiffRequest{SchemaVersion:1,TenantID:a.Snapshot.TenantID,Before:old,After:reordered}
 same,err:=inventory.CompareSnapshots(ctx,store,q);if err!=nil||same.SemanticChanged||len(same.EvidenceChanged)!=0||same.Unchanged!=3||same.Before.EdgeSetHash!=same.After.EdgeSetHash{t.Fatalf("reorder %#v %v",same,err)}
 b=seed();b.RequestID="c18-change";b.Snapshot.SnapshotID="snapshot-c18-change";write:="write";b.Snapshot.Relationships[1].Permission=&write;b.Snapshot.Relationships[2].Confidence.Score=0.65
 q.After=save(b)
 manifest,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
 diff,err:=inventory.CompareSnapshots(ctx,store,q)
 if err!=nil||!diff.SemanticChanged||len(diff.Added)!=1||len(diff.Removed)!=1||len(diff.EvidenceChanged)!=1||diff.Unchanged!=1||diff.Added[0].Edge.Permission!="write"||diff.Removed[0].Edge.Permission!="read"||diff.EvidenceChanged[0].Edge.Effect!="deny"||diff.InventoryMutated||diff.AuthorizationDecision{t.Fatalf("diff %#v %v",diff,err)}
 if diff.EvidenceChanged[0].Before.SHA256==diff.EvidenceChanged[0].After.SHA256{t.Fatal("evidence change not reflected")}
 if err:=store.Close(ctx);err!=nil{t.Fatal(err)};store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
 again,err:=inventory.CompareSnapshots(ctx,store,q);if err!=nil||!reflect.DeepEqual(diff,again){t.Fatal("restart changed result")}
 after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!reflect.DeepEqual(manifest,after){t.Fatal("inventory changed")}
}
func TestC18MissingMalformedAndUnavailable(t *testing.T){
 ctx:=context.Background();store,err:=storage.OpenFileStore(filepath.Join(t.TempDir(),"data"));if err!=nil{t.Fatal(err)};defer store.Close(ctx)
 var req inventory.CommitRequest;if err:=json.Unmarshal(c18Read(t,"commit-conflicting.json"),&req);err!=nil{t.Fatal(err)}
 receipt,err:=inventory.CommitRevision(ctx,store,req);if err!=nil{t.Fatal(err)}
 ref:=inventory.SnapshotReference{SnapshotID:receipt.SnapshotID,SnapshotSHA256:receipt.SnapshotSHA256}
 q:=inventory.DiffRequest{SchemaVersion:1,TenantID:receipt.TenantID,Before:ref,After:ref}
 bad:=q;bad.After.SnapshotSHA256="sha256:"+strings.Repeat("a",64)
 if _,err:=inventory.CompareSnapshots(ctx,store,bad);err==nil||err.Error()!="DIFF_SOURCE_MISMATCH"{t.Fatal("bad hash accepted")}
 bad=q;bad.After.SnapshotID="missing-snapshot";if _,err:=inventory.CompareSnapshots(ctx,store,bad);!errors.Is(err,storage.ErrNotFound){t.Fatal("missing snapshot")}
 bad=q;bad.TenantID="tenant:other";if _,err:=inventory.CompareSnapshots(ctx,store,bad);!errors.Is(err,storage.ErrNotFound){t.Fatal("cross tenant")}
 if _,err:=inventory.CompareSnapshots(ctx,nil,q);err==nil||err.Error()!="DIFF_STORAGE_UNAVAILABLE"{t.Fatal("nil store")}
 var invalid inventory.CommitRequest;if err:=json.Unmarshal(c18Read(t,"commit-missing-provenance.json"),&invalid);err!=nil{t.Fatal(err)}
 if _,err:=inventory.CommitRevision(ctx,store,invalid);err==nil{t.Fatal("invalid commit")}
 req.RequestID="c18-other-source";req.Snapshot.SnapshotID="snapshot-c18-other-source";req.Snapshot.Source.SourceID="synthetic-other";for i:=range req.Snapshot.Relationships{req.Snapshot.Relationships[i].Provenance.SourceID="synthetic-other"}
 second,err:=inventory.CommitRevision(ctx,store,req);if err!=nil{t.Fatal(err)}
 bad=q;bad.After=inventory.SnapshotReference{SnapshotID:second.SnapshotID,SnapshotSHA256:second.SnapshotSHA256}
 if _,err:=inventory.CompareSnapshots(ctx,store,bad);err==nil||err.Error()!="DIFF_SOURCE_INCOMPARABLE"{t.Fatal("source mismatch")}
 cancelled,cancel:=context.WithCancel(ctx);cancel();if _,err:=inventory.CompareSnapshots(cancelled,store,q);!errors.Is(err,context.Canceled){t.Fatal("cancel")}
 if err:=store.Close(ctx);err!=nil{t.Fatal(err)};if _,err:=inventory.CompareSnapshots(ctx,store,q);err==nil{t.Fatal("closed store")}
}
