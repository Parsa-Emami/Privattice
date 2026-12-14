package export

import (
 "context"
 "crypto/hmac"
 "crypto/rand"
 "crypto/sha256"
 "encoding/hex"
 "encoding/json"
 "time"

 "github.com/Parsa-Emami/Privattice/internal/graph"
 "github.com/Parsa-Emami/Privattice/internal/inventory"
)
const RedactedVersion="privattice-redacted-analysis-v1"
type RedactedEntity struct{
 ID string `json:"id"`
 Kind string `json:"kind"`
}
type RedactedAssertion struct{
 ID string `json:"id"`
 From string `json:"from"`
 To string `json:"to"`
 Kind string `json:"kind"`
 Effect string `json:"effect"`
 Permission string `json:"permission_category"`
 Record string `json:"record_ref"`
}
type RedactedPath struct{
 EntityIDs []string `json:"entity_ids"`
 RelationshipIDs []string `json:"relationship_ids"`
 Records []string `json:"record_refs"`
 Permission string `json:"permission_category"`
 Confidence float64 `json:"confidence"`
}
type RedactedRank struct{
 PathIndex int `json:"path_index"`
 Rank int `json:"rank"`
 Points int `json:"points"`
 ConfidenceBPS int `json:"confidence_bps"`
}
type RedactedPayload struct{
 SchemaVersion int `json:"schema_version"`
 ReportVersion string `json:"report_version"`
 TenantAlias string `json:"tenant_alias"`
 SnapshotAlias string `json:"snapshot_alias"`
 SourceAlias string `json:"source_alias"`
 SnapshotDigestAlias string `json:"snapshot_digest_alias"`
 EdgeDigestAlias string `json:"edge_digest_alias"`
 Query graph.PathQuery `json:"query"`
 Rules Rules `json:"rules"`
 Status string `json:"status"`
 TruncationReason string `json:"truncation_reason"`
 ExpandedVertices int `json:"expanded_vertices"`
 ExaminedEdges int `json:"examined_edges"`
 CycleEdges []string `json:"cycle_edges"`
 CycleReportTruncated bool `json:"cycle_report_truncated"`
 RankingCoverage string `json:"ranking_coverage"`
 Ranking []RedactedRank `json:"ranking"`
 Paths []RedactedPath `json:"paths"`
 Entities []RedactedEntity `json:"entities"`
 Assertions []RedactedAssertion `json:"assertions"`
 AuthoritativeAccessDecision bool `json:"authoritative_access_decision"`
 InventoryMutated bool `json:"inventory_mutated"`
}
func category(permission string)string{
 switch permission{case "read","write","delete","admin":return permission;default:return "other"}
}
func redactedReason(reason string)(string,error){
 switch reason{case "","PATH_LIMIT","DEPTH_LIMIT","EXPANSION_LIMIT","EDGE_LIMIT","CANCELLED","DEADLINE_EXCEEDED","PROVENANCE_UNAVAILABLE":return reason,nil;default:return "",ErrEvidence}
}
// BuildRedacted recomputes a private report inside the engine, then exports
// only a closed allowlist of fields. The randomly generated key is never
// returned, logged, persisted, or reused across reports.
func BuildRedacted(ctx context.Context,repo inventory.Repository,q Request)(Bundle,error){
 if ctx==nil{ctx=context.Background()}
 if err:=q.Query.Validate();err!=nil{return Bundle{},err}
 ctx,cancel:=context.WithTimeout(ctx,time.Duration(q.Query.DeadlineMS)*time.Millisecond);defer cancel()
 original,err:=Build(ctx,repo,q);if err!=nil{return Bundle{},err}
 var p Payload;if err:=json.Unmarshal([]byte(original.PayloadJSON),&p);err!=nil{return Bundle{},err}
 var key [32]byte;if _,err:=rand.Read(key[:]);err!=nil{return Bundle{},err};defer clear(key[:])
 alias:=func(namespace,value string)string{
  mac:=hmac.New(sha256.New,key[:]);_,_=mac.Write([]byte(namespace+"\x00"+value));return namespace+"_"+hex.EncodeToString(mac.Sum(nil))
 }
 reason,err:=redactedReason(p.Analysis.TruncationReason);if err!=nil{return Bundle{},err}
 query:=p.Query;query.SourceEntityID=alias("entity",query.SourceEntityID);query.TargetEntityID=alias("entity",query.TargetEntityID)
 out:=RedactedPayload{SchemaVersion:1,ReportVersion:RedactedVersion,TenantAlias:alias("tenant",q.TenantID),SnapshotAlias:alias("snapshot",q.SnapshotID),SourceAlias:alias("source",p.Source.SourceID),SnapshotDigestAlias:alias("digest",q.SnapshotSHA256),EdgeDigestAlias:alias("edgehash",q.EdgeSetHash),Query:query,Rules:p.Rules,Status:p.Analysis.Status,TruncationReason:reason,ExpandedVertices:p.Analysis.ExpandedVertices,ExaminedEdges:p.Analysis.ExaminedEdges,CycleEdges:[]string{},CycleReportTruncated:p.Analysis.CycleReportTruncated,RankingCoverage:p.Analysis.Ranking.Coverage,Ranking:[]RedactedRank{},Paths:[]RedactedPath{},Entities:[]RedactedEntity{},Assertions:[]RedactedAssertion{}}
 for _,e:=range p.Entities{
  if err:=ctx.Err();err!=nil{return Bundle{},err}
  switch e.Kind{case "principal","group","resource":default:return Bundle{},ErrEvidence}
  out.Entities=append(out.Entities,RedactedEntity{alias("entity",e.ID),e.Kind})
 }
 for _,e:=range p.Assertions{
  if err:=ctx.Err();err!=nil{return Bundle{},err}
  if e.Provenance==nil{return Bundle{},ErrEvidence}
  if e.Kind!="member_of"&&e.Kind!="grants"||e.Effect!="membership"&&e.Effect!="allow"&&e.Effect!="deny"{return Bundle{},ErrEvidence}
  permission:="none";if e.Permission!=nil{permission=category(*e.Permission)}
  out.Assertions=append(out.Assertions,RedactedAssertion{alias("relation",e.ID),alias("entity",e.From),alias("entity",e.To),e.Kind,e.Effect,permission,alias("record",e.Provenance.RecordRef)})
 }
 for _,path:=range p.Analysis.Paths{
  if err:=ctx.Err();err!=nil{return Bundle{},err}
  row:=RedactedPath{EntityIDs:[]string{},RelationshipIDs:[]string{},Records:[]string{},Permission:category(path.Permission),Confidence:path.Confidence}
  for _,id:=range path.EntityIDs{row.EntityIDs=append(row.EntityIDs,alias("entity",id))}
  for _,id:=range path.RelationshipIDs{row.RelationshipIDs=append(row.RelationshipIDs,alias("relation",id))}
  for _,id:=range path.ProvenanceRecordRefs{row.Records=append(row.Records,alias("record",id))}
  out.Paths=append(out.Paths,row)
 }
 for _,id:=range p.Analysis.CycleEdgesIgnored{out.CycleEdges=append(out.CycleEdges,alias("relation",id))}
 for _,entry:=range p.Analysis.Ranking.Entries{out.Ranking=append(out.Ranking,RedactedRank{entry.PathIndex,entry.Rank,entry.Score.Points,entry.Score.ConfidenceBPS})}
 raw,err:=json.Marshal(out);if err!=nil{return Bundle{},err}
 if len(raw)>MaxPayloadBytes{return Bundle{},ErrTooLarge}
 if err:=ctx.Err();err!=nil{return Bundle{},err}
 return Bundle{1,string(raw),hash(raw)},nil
}
