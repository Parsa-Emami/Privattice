// Package export creates portable, non-authoritative analysis bundles from
// the durable inventory, never from client-supplied graph or report results.
package export

import (
 "context"
 "crypto/sha256"
 "encoding/hex"
 "encoding/json"
 "errors"
 "sort"
 "time"

 "github.com/Parsa-Emami/Privattice/internal/contracts"
 "github.com/Parsa-Emami/Privattice/internal/graph"
 "github.com/Parsa-Emami/Privattice/internal/inventory"
 "github.com/Parsa-Emami/Privattice/internal/risk"
)

const Version = "privattice-analysis-report-v1"
const TraversalRuleVersion = "privattice-bounded-simple-path-v1"
const MaxPayloadBytes = 4 << 20
var ErrSourceMismatch=errors.New("REPORT_SOURCE_MISMATCH")
var ErrUnavailable=errors.New("REPORT_STORAGE_UNAVAILABLE")
var ErrTooLarge=errors.New("REPORT_SIZE_LIMIT")
var ErrEvidence=errors.New("REPORT_EVIDENCE_MISMATCH")

type Request struct{
 SchemaVersion int `json:"schema_version"`
 TenantID string `json:"tenant_id"`
 SnapshotID string `json:"snapshot_id"`
 SnapshotSHA256 string `json:"snapshot_sha256"`
 EdgeSetHash string `json:"edge_set_hash"`
 Query graph.PathQuery `json:"query"`
}
type Rules struct{
 TraversalVersion string `json:"traversal_version"`
 RiskWeightVersion string `json:"risk_weight_version"`
 MaxExaminedEdges int `json:"max_examined_edges"`
 Claim string `json:"claim"`
}
type Analysis struct{
 graph.PathResult
 Ranking risk.Ranking `json:"ranking"`
}
type Payload struct{
 SchemaVersion int `json:"schema_version"`
 ReportVersion string `json:"report_version"`
 Source contracts.Source `json:"source"`
 ObservedAt string `json:"observed_at"`
 Query graph.PathQuery `json:"query"`
 Rules Rules `json:"rules"`
 Analysis Analysis `json:"analysis"`
 Entities []contracts.Entity `json:"entities"`
 Assertions []contracts.Relationship `json:"assertions"`
 AuthoritativeAccessDecision bool `json:"authoritative_access_decision"`
 InventoryMutated bool `json:"inventory_mutated"`
}
type Bundle struct{
 SchemaVersion int `json:"schema_version"`
 PayloadJSON string `json:"payload_json"`
 PayloadSHA256 string `json:"payload_sha256"`
}
func hash(raw []byte)string{d:=sha256.Sum256(raw);return "sha256:"+hex.EncodeToString(d[:])}

// Build recomputes the analysis and evidence from an exact durable receipt.
// An incomplete search may be exported with its explicit coverage status;
// interrupted report assembly itself returns no bundle.
func Build(ctx context.Context,repo inventory.Repository,q Request)(Bundle,error){
 if ctx==nil{ctx=context.Background()}
 if err:=q.Query.Validate();err!=nil{return Bundle{},err}
 if q.SchemaVersion!=1{return Bundle{},ErrSourceMismatch}
 ctx,cancel:=context.WithTimeout(ctx,time.Duration(q.Query.DeadlineMS)*time.Millisecond);defer cancel()
 if err:=ctx.Err();err!=nil{return Bundle{},err}
 if repo==nil||repo.Health()!=nil{return Bundle{},ErrUnavailable}
 stored,err:=repo.Load(ctx,q.TenantID,q.SnapshotID);if err!=nil{return Bundle{},err}
 if stored.Commit.SnapshotSHA256!=q.SnapshotSHA256||stored.Snapshot.TenantID!=q.TenantID||stored.Snapshot.SnapshotID!=q.SnapshotID{return Bundle{},ErrSourceMismatch}
 result,err:=graph.Enumerate(ctx,stored,q.EdgeSetHash,q.Query);if err!=nil{return Bundle{},err}
 ranking,err:=risk.Rank(ctx,result);if err!=nil{return Bundle{},err}
 p:=Payload{SchemaVersion:1,ReportVersion:Version,Source:stored.Snapshot.Source,ObservedAt:stored.Snapshot.ObservedAt,Query:q.Query,Rules:Rules{TraversalRuleVersion,risk.WeightVersion,graph.MaxExaminedEdges,"potential_access_path"},Analysis:Analysis{result,ranking},Entities:[]contracts.Entity{},Assertions:[]contracts.Relationship{}}
 entityIDs,edgeIDs:=map[string]bool{},map[string]bool{}
 entityIDs[q.Query.SourceEntityID]=true;entityIDs[q.Query.TargetEntityID]=true
 for _,path:=range result.Paths{
  for _,id:=range path.EntityIDs{entityIDs[id]=true}
  for _,id:=range path.RelationshipIDs{edgeIDs[id]=true}
 }
 for _,id:=range result.CycleEdgesIgnored{edgeIDs[id]=true}
 for _,edge:=range stored.Snapshot.Relationships{
  if err:=ctx.Err();err!=nil{return Bundle{},err}
  if edgeIDs[edge.ID]{p.Assertions=append(p.Assertions,edge);entityIDs[edge.From]=true;entityIDs[edge.To]=true}
 }
 for _,entity:=range stored.Snapshot.Entities{
  if err:=ctx.Err();err!=nil{return Bundle{},err}
  if entityIDs[entity.ID]{p.Entities=append(p.Entities,entity)}
 }
 if len(p.Entities)!=len(entityIDs)||len(p.Assertions)!=len(edgeIDs){return Bundle{},ErrEvidence}
 sort.Slice(p.Entities,func(i,j int)bool{return p.Entities[i].ID<p.Entities[j].ID})
 sort.Slice(p.Assertions,func(i,j int)bool{return p.Assertions[i].ID<p.Assertions[j].ID})
 raw,err:=json.Marshal(p);if err!=nil{return Bundle{},err}
 if len(raw)>MaxPayloadBytes{return Bundle{},ErrTooLarge}
 if err:=ctx.Err();err!=nil{return Bundle{},err}
 return Bundle{1,string(raw),hash(raw)},nil
}
