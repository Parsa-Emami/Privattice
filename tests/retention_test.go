//go:build linux

package storage_test
import(
 "context"
 "crypto/sha256"
 "encoding/hex"
 "encoding/json"
 "errors"
 "os"
 "path/filepath"
 "testing"
 "time"
 report "github.com/Parsa-Emami/Privattice/internal/export"
 "github.com/Parsa-Emami/Privattice/internal/graph"
 "github.com/Parsa-Emami/Privattice/internal/inventory"
 "github.com/Parsa-Emami/Privattice/internal/retention"
 "github.com/Parsa-Emami/Privattice/internal/storage"
)
func c24Read(t *testing.T,name string)[]byte{t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C24",name));if err!=nil{t.Fatal(err)};return b}
func TestC24FixtureHashes(t *testing.T){
 var m fixtureManifest;if err:=json.Unmarshal(c24Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
 if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=2{t.Fatal("manifest")}
 for _,f:=range m.Fixtures{d:=sha256.Sum256(c24Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture hash")}}
}
func TestC24RetentionRejectsReplayAndInvalidatesAuthority(t *testing.T){
 ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer func(){_=store.Close(ctx)}()
 var req inventory.CommitRequest;if err:=json.Unmarshal(c24Read(t,"commit-positive.json"),&req);err!=nil{t.Fatal(err)}
 receipt,err:=inventory.CommitRevision(ctx,store,req);if err!=nil{t.Fatal(err)}
 saved,err:=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID);if err!=nil{t.Fatal(err)}
 projection,err:=graph.Build(ctx,saved,graph.DefaultLimits());if err!=nil{t.Fatal(err)}
 cutoff:=time.Now().UTC().Format(time.RFC3339Nano)
 q:=retention.Request{TenantID:req.Snapshot.TenantID,Before:cutoff}
 p,err:=store.PlanRetention(ctx,q);if err!=nil||len(p.Entries)!=1||p.Entries[0].SHA256!=receipt.SnapshotSHA256{t.Fatalf("plan %#v %v",p,err)}
 var other inventory.CommitRequest;if err:=json.Unmarshal(c24Read(t,"commit-positive.json"),&other);err!=nil{t.Fatal(err)};other.RequestID="c24-other";other.Snapshot.TenantID="tenant:other";other.Snapshot.SnapshotID="snapshot-c24-other";for i:=range other.Snapshot.Entities{other.Snapshot.Entities[i].TenantID="tenant:other"};for i:=range other.Snapshot.Relationships{other.Snapshot.Relationships[i].TenantID="tenant:other"}
 if _,err:=inventory.CommitRevision(ctx,store,other);err!=nil{t.Fatal(err)}
 if _,err:=store.ApplyRetention(ctx,q,p.PlanSHA256);!errors.Is(err,retention.ErrStale){t.Fatal("stale plan accepted")}
 p,err=store.PlanRetention(ctx,q);if err!=nil||len(p.Entries)!=1{t.Fatal("plan refresh")}
 cancelled,cancel:=context.WithCancel(ctx);cancel()
 if _,err:=store.ApplyRetention(cancelled,q,p.PlanSHA256);!errors.Is(err,context.Canceled){t.Fatal("cancel accepted")}
 if _,err:=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID);err!=nil{t.Fatal("prior lost")}
 result,err:=store.ApplyRetention(ctx,q,p.PlanSHA256);if err!=nil||result.Expired!=1||result.ObjectsRemoved!=1||result.GraphCurrent{t.Fatalf("result %#v %v",result,err)}
 if _,err:=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID);!errors.Is(err,storage.ErrNotFound){t.Fatal("expired source visible")}
 if _,err:=inventory.CommitRevision(ctx,store,req);!errors.Is(err,retention.ErrExpired){t.Fatal("expired replay accepted")}
 req.RequestID="c24-new-op";if _,err:=inventory.CommitRevision(ctx,store,req);!errors.Is(err,retention.ErrExpired){t.Fatal("expired identity reused")}
 if _,err:=report.Build(ctx,store,report.Request{SchemaVersion:1,TenantID:req.Snapshot.TenantID,SnapshotID:req.Snapshot.SnapshotID,SnapshotSHA256:receipt.SnapshotSHA256,EdgeSetHash:projection.Summary().EdgeSetHash,Query:graph.PathQuery{SourceEntityID:"principal:alice",TargetEntityID:"resource:payroll",MaxDepth:6,MaxPaths:100,MaxExpandedVertices:10000,DeadlineMS:2000}});!errors.Is(err,storage.ErrNotFound){t.Fatal("expired report accepted")}
 if _,err:=os.Stat(filepath.Join(root,"objects",receipt.SnapshotSHA256[7:]+".json"));!errors.Is(err,os.ErrNotExist){t.Fatal("object remains")}
 if _,err:=store.Load(ctx,other.Snapshot.TenantID,other.Snapshot.SnapshotID);err!=nil{t.Fatal("other tenant lost")}
 hist,err:=store.History(ctx,inventory.HistoryRequest{SchemaVersion:1,TenantID:req.Snapshot.TenantID,Limit:5});if err!=nil||len(hist.Entries)!=0{t.Fatal("expired history")}
 if err:=store.Close(ctx);err!=nil{t.Fatal(err)};store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
 if _,err:=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID);!errors.Is(err,storage.ErrNotFound){t.Fatal("restart resurrected")}
 if _,err:=store.Load(ctx,other.Snapshot.TenantID,other.Snapshot.SnapshotID);err!=nil{t.Fatal("other tenant lost after restart")}
 p,err=store.PlanRetention(ctx,q);if err!=nil||len(p.Entries)!=0{t.Fatal("repeated plan not empty")}
}
func TestC24RejectUnsafeRetentionInputs(t *testing.T){
 ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer store.Close(ctx)
 var req inventory.CommitRequest;if err:=json.Unmarshal(c24Read(t,"commit-positive.json"),&req);err!=nil{t.Fatal(err)}
 c,err:=inventory.CommitRevision(ctx,store,req);if err!=nil{t.Fatal(err)}
 for _,q:=range []retention.Request{{TenantID:"../escape",Before:"not-a-date"},{TenantID:req.Snapshot.TenantID,Before:time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}}{if _,err:=store.PlanRetention(ctx,q);!errors.Is(err,retention.ErrInvalid){t.Fatal("invalid plan")}}
 q:=retention.Request{TenantID:req.Snapshot.TenantID,Before:time.Now().UTC().Format(time.RFC3339Nano)}
 p,err:=store.PlanRetention(ctx,q);if err!=nil{t.Fatal(err)}
 path:=filepath.Join(root,"objects",c.SnapshotSHA256[7:]+".json");outside:=filepath.Join(t.TempDir(),"outside.json")
 if err:=os.Rename(path,outside);err!=nil{t.Fatal(err)};if err:=os.Symlink(outside,path);err!=nil{t.Fatal(err)}
 if _,err:=store.ApplyRetention(ctx,q,p.PlanSHA256);!errors.Is(err,storage.ErrCorrupt){t.Fatal("symlink accepted")}
 if _,err:=os.Stat(outside);err!=nil{t.Fatal("outside removed")}
 if _,err:=os.Stat(filepath.Join(root,"retention.json"));!errors.Is(err,os.ErrNotExist){t.Fatal("ledger changed")}
}
