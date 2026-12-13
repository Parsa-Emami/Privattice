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
 "reflect"
 "testing"
 "github.com/Parsa-Emami/Privattice/internal/contracts"
 report "github.com/Parsa-Emami/Privattice/internal/export"
 "github.com/Parsa-Emami/Privattice/internal/graph"
 "github.com/Parsa-Emami/Privattice/internal/storage"
)
func c23Read(t *testing.T,name string)[]byte{t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C23",name));if err!=nil{t.Fatal(err)};return b}
func TestC23FixtureHashes(t *testing.T){
 var m fixtureManifest;if err:=json.Unmarshal(c23Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
 if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=3{t.Fatal("manifest")}
 for _,f:=range m.Fixtures{d:=sha256.Sum256(c23Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture hash")}}
}
func TestC23PortableReportDurableBinding(t *testing.T){
 ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer func(){_=store.Close(ctx)}()
 var s contracts.InventorySnapshot;if err:=json.Unmarshal(c23Read(t,"snapshot-positive.json"),&s);err!=nil{t.Fatal(err)}
 s.Entities[0].DisplayName="<script>globalThis.c23Sentinel=true</script>"
 stored,h:=c13Store(t,store,s,"c23-report")
 q:=report.Request{SchemaVersion:1,TenantID:s.TenantID,SnapshotID:s.SnapshotID,SnapshotSHA256:stored.Commit.SnapshotSHA256,EdgeSetHash:h,Query:graph.PathQuery{SourceEntityID:"principal:alice",TargetEntityID:"resource:payroll",MaxDepth:6,MaxPaths:100,MaxExpandedVertices:10000,DeadlineMS:2000}}
 before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
 b,err:=report.Build(ctx,store,q);if err!=nil{t.Fatal(err)}
 d:=sha256.Sum256([]byte(b.PayloadJSON));if b.PayloadSHA256!="sha256:"+hex.EncodeToString(d[:]){t.Fatal("digest")}
 var p report.Payload;if err:=json.Unmarshal([]byte(b.PayloadJSON),&p);err!=nil{t.Fatal(err)}
 if p.Query!=q.Query||p.Rules.TraversalVersion!=report.TraversalRuleVersion||p.Rules.RiskWeightVersion!="privattice-risk-v1"||p.Rules.MaxExaminedEdges!=50000||p.Analysis.SnapshotSHA256!=q.SnapshotSHA256||p.Analysis.EdgeSetHash!=h||p.Analysis.Status!="complete"||len(p.Analysis.Paths)!=1||len(p.Assertions)!=2||len(p.Entities)!=3||p.InventoryMutated||p.AuthoritativeAccessDecision||p.Analysis.Ranking.Entries[0].Score.Points!=45{t.Fatalf("binding %#v",p)}
 found:=false;for _,e:=range p.Entities{if e.DisplayName==s.Entities[0].DisplayName{found=true}};if !found{t.Fatal("sentinel not preserved")}
 if err:=store.Close(ctx);err!=nil{t.Fatal(err)};store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
 again,err:=report.Build(ctx,store,q);if err!=nil||!reflect.DeepEqual(b,again){t.Fatal("restart report changed")}
 after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!reflect.DeepEqual(before,after){t.Fatal("inventory modified")}
 bad:=q;bad.SnapshotSHA256="sha256:wrong";if _,err:=report.Build(ctx,store,bad);!errors.Is(err,report.ErrSourceMismatch){t.Fatal("source mismatch")}
 bad=q;bad.Query.MaxDepth=7;if _,err:=report.Build(ctx,store,bad);err==nil{t.Fatal("limit")}
 cancelCtx,cancel:=context.WithCancel(ctx);cancel();if b,err:=report.Build(cancelCtx,store,q);!errors.Is(err,context.Canceled)||b.PayloadJSON!=""{t.Fatal("cancelled report")}
 if _,err:=report.Build(ctx,nil,q);!errors.Is(err,report.ErrUnavailable){t.Fatal("unavailable")}
}
func TestC23PartialAndEmptyReport(t *testing.T){
 ctx:=context.Background();store,err:=storage.OpenFileStore(filepath.Join(t.TempDir(),"data"));if err!=nil{t.Fatal(err)};defer store.Close(ctx)
 var s contracts.InventorySnapshot;if err:=json.Unmarshal(c23Read(t,"snapshot-branching.json"),&s);err!=nil{t.Fatal(err)}
 stored,h:=c13Store(t,store,s,"c23-branch")
 q:=report.Request{SchemaVersion:1,TenantID:s.TenantID,SnapshotID:s.SnapshotID,SnapshotSHA256:stored.Commit.SnapshotSHA256,EdgeSetHash:h,Query:graph.PathQuery{SourceEntityID:"principal:brancher",TargetEntityID:"resource:branch-target",MaxDepth:6,MaxPaths:1,MaxExpandedVertices:10000,DeadlineMS:2000}}
 b,err:=report.Build(ctx,store,q);if err!=nil{t.Fatal(err)}
 var p report.Payload;if err:=json.Unmarshal([]byte(b.PayloadJSON),&p);err!=nil{t.Fatal(err)}
 if p.Analysis.Status!="partial"||p.Analysis.TruncationReason!="PATH_LIMIT"||p.Analysis.Ranking.Coverage!="partial_returned_paths"{t.Fatal("partial")}
 s.SnapshotID="snapshot-c23-denied";for i:=range s.Relationships{if s.Relationships[i].Kind=="grants"{s.Relationships[i].Effect="deny"}}
 stored,h=c13Store(t,store,s,"c23-denied");q.SnapshotID=s.SnapshotID;q.SnapshotSHA256=stored.Commit.SnapshotSHA256;q.EdgeSetHash=h
 b,err=report.Build(ctx,store,q);if err!=nil{t.Fatal(err)};if err:=json.Unmarshal([]byte(b.PayloadJSON),&p);err!=nil{t.Fatal(err)}
 if p.Analysis.Status!="complete"||len(p.Analysis.Paths)!=0||len(p.Assertions)!=0||p.AuthoritativeAccessDecision{t.Fatal("empty report")}
}
