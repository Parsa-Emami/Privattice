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
 "regexp"
 "strings"
 "testing"
 "github.com/Parsa-Emami/Privattice/internal/contracts"
 report "github.com/Parsa-Emami/Privattice/internal/export"
 "github.com/Parsa-Emami/Privattice/internal/graph"
 "github.com/Parsa-Emami/Privattice/internal/storage"
)
func c25Read(t *testing.T,name string)[]byte{t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C25",name));if err!=nil{t.Fatal(err)};return b}
func TestC25FixtureHashes(t *testing.T){
 var m fixtureManifest;if err:=json.Unmarshal(c25Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
 if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=3{t.Fatal("manifest")}
 for _,f:=range m.Fixtures{d:=sha256.Sum256(c25Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture hash")}}
}
func TestC25RedactionConsistencyAndNoMapping(t *testing.T){
 ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer store.Close(ctx)
 var s contracts.InventorySnapshot;if err:=json.Unmarshal(c25Read(t,"snapshot-positive.json"),&s);err!=nil{t.Fatal(err)}
 s.Entities[0].DisplayName="<script>globalThis.c25Sentinel=true</script>"
 stored,h:=c13Store(t,store,s,"c25-private")
 q:=report.Request{SchemaVersion:1,TenantID:s.TenantID,SnapshotID:s.SnapshotID,SnapshotSHA256:stored.Commit.SnapshotSHA256,EdgeSetHash:h,Query:graph.PathQuery{SourceEntityID:"principal:alice",TargetEntityID:"resource:payroll",MaxDepth:6,MaxPaths:100,MaxExpandedVertices:10000,DeadlineMS:2000}}
 before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
 b,err:=report.BuildRedacted(ctx,store,q);if err!=nil{t.Fatal(err)}
 d:=sha256.Sum256([]byte(b.PayloadJSON));if b.PayloadSHA256!="sha256:"+hex.EncodeToString(d[:]){t.Fatal("checksum")}
 var p report.RedactedPayload;if err:=json.Unmarshal([]byte(b.PayloadJSON),&p);err!=nil{t.Fatal(err)}
 if p.ReportVersion!=report.RedactedVersion||p.Status!="complete"||len(p.Paths)!=1||len(p.Assertions)!=2||len(p.Entities)!=3||len(p.Ranking)!=1||p.AuthoritativeAccessDecision||p.InventoryMutated{t.Fatal("shape")}
 for _,secret:=range []string{s.TenantID,s.SnapshotID,s.Source.SourceID,s.Source.RecordSetID,s.ObservedAt,q.SnapshotSHA256,h,"c25Sentinel","principal:alice","resource:payroll","membership:alice-finance","grant:finance-payroll-read","acl/acl-001","Alice Example","display_name","record_set_id","mapping","observed_at"}{if strings.Contains(b.PayloadJSON,secret){t.Fatalf("raw value or key leaked: %s",secret)}}
 ids:=map[string]bool{};for _,e:=range p.Entities{if !regexp.MustCompile(`^entity_[a-f0-9]{64}$`).MatchString(e.ID){t.Fatal("entity alias")};ids[e.ID]=true}
 edges:=map[string]report.RedactedAssertion{};for _,e:=range p.Assertions{if !ids[e.From]||!ids[e.To]{t.Fatal("dangling alias")};edges[e.ID]=e}
 path:=p.Paths[0];if path.EntityIDs[0]!=p.Query.SourceEntityID||path.EntityIDs[len(path.EntityIDs)-1]!=p.Query.TargetEntityID{t.Fatal("query binding")}
 for i,id:=range path.RelationshipIDs{e,ok:=edges[id];if !ok||e.From!=path.EntityIDs[i]||e.To!=path.EntityIDs[i+1]||e.Record!=path.Records[i]{t.Fatal("relation binding")}}
 second,err:=report.BuildRedacted(ctx,store,q);if err!=nil{t.Fatal(err)};var p2 report.RedactedPayload;if err:=json.Unmarshal([]byte(second.PayloadJSON),&p2);err!=nil{t.Fatal(err)}
 if p2.TenantAlias==p.TenantAlias||p2.SnapshotAlias==p.SnapshotAlias||p2.Paths[0].EntityIDs[0]==path.EntityIDs[0]{t.Fatal("linkable aliases")}
 after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||string(before)!=string(after){t.Fatal("inventory mutated")}
 c,cancel:=context.WithCancel(ctx);cancel();if b,err:=report.BuildRedacted(c,store,q);!errors.Is(err,context.Canceled)||b.PayloadJSON!=""{t.Fatal("cancel")}
 if _,err:=report.BuildRedacted(ctx,nil,q);!errors.Is(err,report.ErrUnavailable){t.Fatal("unavailable")}
 q.Query.MaxDepth=7;if _,err:=report.BuildRedacted(ctx,store,q);err==nil{t.Fatal("invalid bounds")}
}
func TestC25PartialAndEmptyRedaction(t *testing.T){
 ctx:=context.Background();store,err:=storage.OpenFileStore(filepath.Join(t.TempDir(),"data"));if err!=nil{t.Fatal(err)};defer store.Close(ctx)
 var s contracts.InventorySnapshot;if err:=json.Unmarshal(c25Read(t,"snapshot-branching.json"),&s);err!=nil{t.Fatal(err)}
 stored,h:=c13Store(t,store,s,"c25-branch")
 q:=report.Request{SchemaVersion:1,TenantID:s.TenantID,SnapshotID:s.SnapshotID,SnapshotSHA256:stored.Commit.SnapshotSHA256,EdgeSetHash:h,Query:graph.PathQuery{SourceEntityID:"principal:brancher",TargetEntityID:"resource:branch-target",MaxDepth:6,MaxPaths:1,MaxExpandedVertices:10000,DeadlineMS:2000}}
 b,err:=report.BuildRedacted(ctx,store,q);if err!=nil{t.Fatal(err)};var p report.RedactedPayload;if err:=json.Unmarshal([]byte(b.PayloadJSON),&p);err!=nil{t.Fatal(err)}
 if p.Status!="partial"||p.TruncationReason!="PATH_LIMIT"||len(p.Paths)!=1||p.RankingCoverage!="partial_returned_paths"{t.Fatal("partial")}
 s.SnapshotID="snapshot-c25-denied";for i:=range s.Relationships{if s.Relationships[i].Kind=="grants"{s.Relationships[i].Effect="deny"}}
 stored,h=c13Store(t,store,s,"c25-denied");q.SnapshotID=s.SnapshotID;q.SnapshotSHA256=stored.Commit.SnapshotSHA256;q.EdgeSetHash=h
 b,err=report.BuildRedacted(ctx,store,q);if err!=nil{t.Fatal(err)};if err:=json.Unmarshal([]byte(b.PayloadJSON),&p);err!=nil{t.Fatal(err)}
 if p.Status!="complete"||len(p.Paths)!=0||len(p.Assertions)!=0||len(p.Entities)!=2||p.AuthoritativeAccessDecision{t.Fatal("empty")}
}
