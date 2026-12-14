//go:build linux

package storage_test

import (
 "context"
 "crypto/sha256"
 "encoding/hex"
 "encoding/json"
 "errors"
 "fmt"
 "os"
 "path/filepath"
 "reflect"
 "runtime"
 "slices"
 "testing"
 "time"

 "github.com/Parsa-Emami/Privattice/internal/contracts"
 "github.com/Parsa-Emami/Privattice/internal/graph"
 "github.com/Parsa-Emami/Privattice/internal/inventory"
 "github.com/Parsa-Emami/Privattice/internal/risk"
 "github.com/Parsa-Emami/Privattice/internal/storage"
)

// Compact deterministic synthetic workload: a two-hop queried component
// and a disconnected cyclic component. No claim of worst-case topology.
func c26Generate(vertices,edges int) contracts.InventorySnapshot {
 const observed="2026-12-01T12:00:00Z"
 s:=contracts.InventorySnapshot{SchemaVersion:1,SnapshotID:fmt.Sprintf("c26-%d-%d",vertices,edges),TenantID:"t",Source:contracts.Source{SourceID:"s",SourceType:"repository_fixture",RecordSetID:"c26-v1"},ObservedAt:observed,Entities:make([]contracts.Entity,0,vertices),Relationships:make([]contracts.Relationship,0,edges)}
 addEntity:=func(id,kind string){s.Entities=append(s.Entities,contracts.Entity{ID:id,Kind:kind,TenantID:"t",DisplayName:id,SourceRef:id})}
 addEntity("p","principal");addEntity("r","resource")
 group:=func(i int)string{return fmt.Sprintf("g%d",i)}
 for i:=0;i<vertices-2;i++{addEntity(group(i),"group")}
 read:="read"
 add:=func(id,from,to,kind,effect string,permission *string){
  s.Relationships=append(s.Relationships,contracts.Relationship{ID:id,Kind:kind,From:from,To:to,TenantID:"t",Effect:effect,Permission:permission,Provenance:&contracts.Provenance{SourceID:"s",RecordRef:id,ObservedAt:observed},Confidence:&contracts.Confidence{Score:.95,Label:"observed",Basis:"record"}})
 }
 add("m0","p","g0","member_of","membership",nil);add("a0","g0","r","grants","allow",&read)
 n:=vertices-3
 for i:=0;i<edges-2;i++{from:=i%n;offset:=1+(i/n)%(n-1);to:=(from+offset)%n;add(fmt.Sprintf("m%d",i+1),group(from+1),group(to+1),"member_of","membership",nil)}
 return s
}
func c26Query()graph.PathQuery{return graph.PathQuery{SourceEntityID:"p",TargetEntityID:"r",MaxDepth:6,MaxPaths:100,MaxExpandedVertices:10000,DeadlineMS:2000}}
func c26Commit(tb testing.TB,store storage.Store,s contracts.InventorySnapshot,op string)(inventory.StoredSnapshot,graph.Summary){
 tb.Helper();ctx:=context.Background()
 if _,err:=inventory.CommitRevision(ctx,store,inventory.CommitRequest{SchemaVersion:1,APIVersion:"v1",RequestID:op,Snapshot:s});err!=nil{tb.Fatal("commit",err)}
 saved,err:=store.Load(ctx,s.TenantID,s.SnapshotID);if err!=nil{tb.Fatal("load",err)}
 p,err:=graph.Build(ctx,saved,graph.DefaultLimits());if err!=nil{tb.Fatal("projection",err)}
 return saved,p.Summary()
}
func c26AssertPath(tb testing.TB,out graph.PathResult){
 tb.Helper()
 if out.Status!="complete"||out.Truncated||out.AuthoritativeAccessDecision||len(out.Paths)!=1||!reflect.DeepEqual(out.Paths[0].EntityIDs,[]string{"p","g0","r"})||!reflect.DeepEqual(out.Paths[0].RelationshipIDs,[]string{"m0","a0"})||out.Paths[0].Confidence!=.95{tb.Fatalf("unexpected bounded path: %#v",out)}
}
func c26Fixture(t *testing.T,name string)[]byte{t.Helper();b,err:=os.ReadFile(filepath.Join("fixtures","privattice","C26",name));if err!=nil{t.Fatal(err)};return b}
func TestC26FixtureHashes(t *testing.T){
 var m fixtureManifest;if err:=json.Unmarshal(c26Fixture(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
 if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=3{t.Fatal("manifest")}
 for _,f:=range m.Fixtures{d:=sha256.Sum256(c26Fixture(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture hash")}}
}
func TestC26BoundedWorkloadAndSemanticDeterminism(t *testing.T){
 ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer func(){_=store.Close(ctx)}()
 s:=c26Generate(2000,10000);saved,summary:=c26Commit(t,store,s,"c26-original")
 if summary.VertexCount!=2000||summary.EdgeCount!=10000||summary.ProjectionBytes>graph.MaxProjectionBytes||summary.MaxOutDegree>graph.MaxOutDegree||summary.Authoritative||summary.AuthorizationDecision{t.Fatalf("projection %#v",summary)}
 before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
 q:=c26Query();out,err:=graph.Enumerate(ctx,saved,summary.EdgeSetHash,q);if err!=nil{t.Fatal(err)};c26AssertPath(t,out)
 ranking,err:=risk.Rank(ctx,out);if err!=nil||len(ranking.Entries)!=1||ranking.Entries[0].Score.Points!=45{t.Fatal("ranking",err)}
 if err:=store.Close(ctx);err!=nil{t.Fatal(err)};store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
 again,err:=store.Load(ctx,s.TenantID,s.SnapshotID);if err!=nil{t.Fatal(err)}
 repeat,err:=graph.Enumerate(ctx,again,summary.EdgeSetHash,q);if err!=nil||!reflect.DeepEqual(out,repeat){t.Fatal("restart changed result",err)}
 after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!reflect.DeepEqual(before,after){t.Fatal("analysis mutated inventory")}
 s.SnapshotID="c26-reordered";slices.Reverse(s.Entities);slices.Reverse(s.Relationships)
 reordered,h:=c26Commit(t,store,s,"c26-reordered")
 result,err:=graph.Enumerate(ctx,reordered,h.EdgeSetHash,q);if err!=nil||h.EdgeSetHash!=summary.EdgeSetHash||!reflect.DeepEqual(result.Paths,out.Paths)||result.ExaminedEdges!=out.ExaminedEdges{t.Fatal("reordered result",err)}
 s.SnapshotID="c26-changed";for i:=range s.Relationships{if s.Relationships[i].ID=="a0"{s.Relationships[i].Effect="deny"}}
 changed,h2:=c26Commit(t,store,s,"c26-changed")
 noPaths,err:=graph.Enumerate(ctx,changed,h2.EdgeSetHash,q);if err!=nil||h2.EdgeSetHash==summary.EdgeSetHash||noPaths.Status!="complete"||len(noPaths.Paths)!=0{t.Fatal("changed semantic fact",err)}
}
func TestC26OverloadCycleAndCancellation(t *testing.T){
 ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer store.Close(ctx)
 var s contracts.InventorySnapshot;if err:=json.Unmarshal(c26Fixture(t,"snapshot-cycle.json"),&s);err!=nil{t.Fatal(err)}
 saved,summary:=c26Commit(t,store,s,"c26-cycle")
 q:=graph.PathQuery{SourceEntityID:"group:cycle-a",TargetEntityID:"resource:cycle-report",MaxDepth:6,MaxPaths:100,MaxExpandedVertices:10000,DeadlineMS:2000}
 out,err:=graph.Enumerate(ctx,saved,summary.EdgeSetHash,q);if err!=nil||out.Status!="complete"||len(out.Paths)!=1||len(out.CycleEdgesIgnored)==0{t.Fatal("cycle",err)}
 q.MaxExpandedVertices=1;out,err=graph.Enumerate(ctx,saved,summary.EdgeSetHash,q);if err!=nil||out.Status!="partial"||out.TruncationReason!="EXPANSION_LIMIT"{t.Fatal("expansion",err)}
 q.MaxExpandedVertices=10000;c,cancel:=context.WithCancel(ctx);cancel();if _,err:=graph.Enumerate(c,saved,summary.EdgeSetHash,q);!errors.Is(err,context.Canceled){t.Fatal("cancel",err)}
 expired,stop:=context.WithDeadline(ctx,time.Now().Add(-time.Second));defer stop();if _,err:=graph.Enumerate(expired,saved,summary.EdgeSetHash,q);!errors.Is(err,context.DeadlineExceeded){t.Fatal("deadline",err)}
 q.MaxPaths=101;if _,err:=graph.Enumerate(ctx,saved,summary.EdgeSetHash,q);err==nil||err.Error()!="QUERY_LIMIT_EXCEEDED"{t.Fatal("query limit",err)}
 var high contracts.InventorySnapshot;if err:=json.Unmarshal(c26Fixture(t,"snapshot-positive.json"),&high);err!=nil{t.Fatal(err)}
 high.SnapshotID="c26-overdegree";template:=high.Relationships[1];high.Relationships=make([]contracts.Relationship,graph.MaxOutDegree+1)
 for i:=range high.Relationships{e:=template;e.ID=fmt.Sprintf("grant:capacity-%d",i);high.Relationships[i]=e}
 if _,err:=inventory.CommitRevision(ctx,store,inventory.CommitRequest{SchemaVersion:1,APIVersion:"v1",RequestID:"c26-high",Snapshot:high});err!=nil{t.Fatal(err)}
 durable,err:=store.Load(ctx,high.TenantID,high.SnapshotID);if err!=nil{t.Fatal(err)}
 p,err:=graph.Build(ctx,durable,graph.DefaultLimits());if p!=nil||err==nil||err.Error()!="GRAPH_DEGREE_LIMIT"{t.Fatal("degree limit",err)}
 before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
 over:=c26Generate(contracts.MaxEntities+1,10)
 if _,err:=inventory.CommitRevision(ctx,store,inventory.CommitRequest{SchemaVersion:1,APIVersion:"v1",RequestID:"c26-over",Snapshot:over});err==nil{t.Fatal("over-count committed")}
 after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!reflect.DeepEqual(before,after){t.Fatal("rejected input changed authority")}
}

// Separate explicit benchmark gate. Each measured operation reloads durable
// bytes, verifies receipts, builds CSR, enumerates and ranks under one deadline.
func BenchmarkC26Target(b *testing.B){
 for _,size:=range []struct{label string;vertices,edges int}{{"lower_2000_10000",2000,10000},{"target_10000_50000",10000,50000}}{
  b.Run(size.label,func(b *testing.B){
   ctx:=context.Background();root:=filepath.Join(b.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{b.Fatal(err)};defer store.Close(ctx)
   s:=c26Generate(size.vertices,size.edges);stored,summary:=c26Commit(b,store,s,"c26-bench")
   if summary.VertexCount!=size.vertices||summary.EdgeCount!=size.edges||summary.ProjectionBytes>graph.MaxProjectionBytes||summary.Authoritative||summary.AuthorizationDecision{b.Fatal("projection budget")}
   before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{b.Fatal(err)}
   b.ReportAllocs();b.ResetTimer();var worst time.Duration
   for i:=0;i<b.N;i++{
    start:=time.Now();queryCtx,cancel:=context.WithTimeout(ctx,2*time.Second)
    loaded,err:=store.Load(queryCtx,s.TenantID,s.SnapshotID);if err!=nil{cancel();b.Fatal("durable load",err)}
    out,err:=graph.Enumerate(queryCtx,loaded,summary.EdgeSetHash,c26Query());if err!=nil{cancel();b.Fatal("query",err)}
    ranked,err:=risk.Rank(queryCtx,out);deadlineErr:=queryCtx.Err();cancel()
    elapsed:=time.Since(start);if elapsed>worst{worst=elapsed}
    if err!=nil||deadlineErr!=nil||elapsed>2*time.Second||len(ranked.Entries)!=1{b.Fatalf("analysis budget: %v %v %v",err,deadlineErr,elapsed)}
    c26AssertPath(b,out)
   }
   b.StopTimer();b.ReportMetric(float64(worst.Nanoseconds()),"max-ns/op");b.ReportMetric(float64(summary.ProjectionBytes),"csr-B");b.ReportMetric(float64(stored.Commit.Bytes),"snapshot-B");b.ReportMetric(float64(runtime.GOMAXPROCS(0)),"gomaxprocs")
   after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!reflect.DeepEqual(before,after){b.Fatal("benchmark mutated inventory")}
  })
 }
}
