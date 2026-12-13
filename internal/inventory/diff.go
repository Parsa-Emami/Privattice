package inventory

import (
 "context"
 "encoding/json"
 "sort"
 "github.com/Parsa-Emami/Privattice/internal/contracts"
)

const DiffVersion = "privattice-semantic-diff-v1"
const MaxDiffChanges = 256

type DiffError struct{Code string}
func(e *DiffError)Error()string{return e.Code}
func diffError(code string)error{return &DiffError{code}}

type DiffRequest struct {
 SchemaVersion int `json:"schema_version"`
 TenantID string `json:"tenant_id"`
 Before SnapshotReference `json:"before"`
 After SnapshotReference `json:"after"`
}
type SemanticEdge struct {
 Kind string `json:"kind"`
 From string `json:"from"`
 To string `json:"to"`
 Effect string `json:"effect"`
 Permission string `json:"permission"`
}
type EvidenceDigest struct {
 Count int `json:"count"`
 SHA256 string `json:"sha256"`
}
type EdgeDelta struct {
 Edge SemanticEdge `json:"edge"`
 Before *EvidenceDigest `json:"before"`
 After *EvidenceDigest `json:"after"`
}
type DiffSource struct {
 SnapshotReference
 Revision uint64 `json:"revision"`
 EdgeSetHash string `json:"edge_set_hash"`
}
type DiffResult struct {
 SchemaVersion int `json:"schema_version"`
 DiffVersion string `json:"diff_version"`
 TenantID string `json:"tenant_id"`
 SourceID string `json:"source_id"`
 Before DiffSource `json:"before"`
 After DiffSource `json:"after"`
 Added []EdgeDelta `json:"added"`
 Removed []EdgeDelta `json:"removed"`
 EvidenceChanged []EdgeDelta `json:"evidence_changed"`
 Unchanged int `json:"unchanged"`
 SemanticChanged bool `json:"semantic_changed"`
 InventoryMutated bool `json:"inventory_mutated"`
 AuthorizationDecision bool `json:"authorization_decision"`
}
func(q DiffRequest)Validate()error{
 if q.SchemaVersion!=1||!resolveID.MatchString(q.TenantID){return diffError("DIFF_INVALID_REQUEST")}
 for _,ref:=range []SnapshotReference{q.Before,q.After}{if !resolveID.MatchString(ref.SnapshotID)||!resolveDigest.MatchString(ref.SnapshotSHA256){return diffError("DIFF_INVALID_REFERENCE")}}
 return nil
}
// CompareSnapshots compares assertions, not effective policy. Duplicate
// semantic edges collapse into one key while evidence changes remain visible.
// Both authoritative objects are loaded and verified; nothing is written.
func CompareSnapshots(ctx context.Context,repo Repository,q DiffRequest)(DiffResult,error){
 if err:=q.Validate();err!=nil{return DiffResult{},err}
 if ctx==nil{ctx=context.Background()}
 ctx,cancel:=context.WithTimeout(ctx,contracts.MaxValidationDuration);defer cancel()
 if err:=ctx.Err();err!=nil{return DiffResult{},err}
 if repo==nil||repo.Health()!=nil{return DiffResult{},diffError("DIFF_STORAGE_UNAVAILABLE")}
 load:=func(ref SnapshotReference)(Normalized,DiffSource,error){
  stored,err:=repo.Load(ctx,q.TenantID,ref.SnapshotID);if err!=nil{return Normalized{},DiffSource{},err}
  s,c:=stored.Snapshot,stored.Commit
  raw,err:=json.Marshal(s);if err!=nil{return Normalized{},DiffSource{},diffError("DIFF_SOURCE_INVALID")}
  hash,err:=digest(s)
  if err!=nil||!c.Persisted||c.GraphProjectionCreated||c.Revision==0||c.Bytes!=int64(len(raw))||c.TenantID!=q.TenantID||s.TenantID!=q.TenantID||c.SnapshotID!=ref.SnapshotID||s.SnapshotID!=ref.SnapshotID||c.SnapshotSHA256!=ref.SnapshotSHA256||hash!=ref.SnapshotSHA256{return Normalized{},DiffSource{},diffError("DIFF_SOURCE_MISMATCH")}
  normalized,issues:=Normalize(ctx,s)
  if err:=ctx.Err();err!=nil{return Normalized{},DiffSource{},err}
  if len(issues)!=0{return Normalized{},DiffSource{},diffError("DIFF_SOURCE_INVALID")}
  return normalized,DiffSource{ref,c.Revision,normalized.EdgeSetHash},nil
 }
 before,b,err:=load(q.Before);if err!=nil{return DiffResult{},err}
 after,a,err:=load(q.After);if err!=nil{return DiffResult{},err}
 if before.Snapshot.Source.SourceID!=after.Snapshot.Source.SourceID||before.Snapshot.Source.SourceType!=after.Snapshot.Source.SourceType{return DiffResult{},diffError("DIFF_SOURCE_INCOMPARABLE")}
 group:=func(s Normalized)(map[SemanticEdge]EvidenceDigest,error){
  groups:=map[SemanticEdge][]contracts.Relationship{}
  for _,e:=range s.Snapshot.Relationships{
   if err:=ctx.Err();err!=nil{return nil,err}
   key:=SemanticEdge{Kind:e.Kind,From:e.From,To:e.To,Effect:e.Effect}
   if e.Permission!=nil{key.Permission=*e.Permission}
   groups[key]=append(groups[key],e)
  }
  out:=make(map[SemanticEdge]EvidenceDigest,len(groups))
  for k,es:=range groups{
   if err:=ctx.Err();err!=nil{return nil,err}
   hash,err:=digest(es);if err!=nil{return nil,diffError("DIFF_HASH_FAILED")}
   out[k]=EvidenceDigest{len(es),hash}
  }
  return out,nil
 }
 old,err:=group(before);if err!=nil{return DiffResult{},err}
 next,err:=group(after);if err!=nil{return DiffResult{},err}
 out:=DiffResult{SchemaVersion:1,DiffVersion:DiffVersion,TenantID:q.TenantID,SourceID:before.Snapshot.Source.SourceID,Before:b,After:a,Added:[]EdgeDelta{},Removed:[]EdgeDelta{},EvidenceChanged:[]EdgeDelta{}}
 changes:=func()int{return len(out.Added)+len(out.Removed)+len(out.EvidenceChanged)}
 for k,v:=range old{
  if err:=ctx.Err();err!=nil{return DiffResult{},err}
  n,ok:=next[k]
  if !ok{out.Removed=append(out.Removed,EdgeDelta{k,&v,nil})}else if n!=v{out.EvidenceChanged=append(out.EvidenceChanged,EdgeDelta{k,&v,&n})}else{out.Unchanged++}
  if changes()>MaxDiffChanges{return DiffResult{},diffError("DIFF_CHANGE_LIMIT")}
 }
 for k,v:=range next{
  if err:=ctx.Err();err!=nil{return DiffResult{},err}
  if _,ok:=old[k];!ok{out.Added=append(out.Added,EdgeDelta{k,nil,&v})}
  if changes()>MaxDiffChanges{return DiffResult{},diffError("DIFF_CHANGE_LIMIT")}
 }
 less:=func(a,b SemanticEdge)bool{
  if a.Kind!=b.Kind{return a.Kind<b.Kind};if a.From!=b.From{return a.From<b.From};if a.To!=b.To{return a.To<b.To};if a.Effect!=b.Effect{return a.Effect<b.Effect};return a.Permission<b.Permission
 }
 for _,entries:=range [][]EdgeDelta{out.Added,out.Removed,out.EvidenceChanged}{sort.Slice(entries,func(i,j int)bool{return less(entries[i].Edge,entries[j].Edge)})}
 out.SemanticChanged=len(out.Added)+len(out.Removed)>0
 if err:=ctx.Err();err!=nil{return DiffResult{},err}
 return out,nil
}
