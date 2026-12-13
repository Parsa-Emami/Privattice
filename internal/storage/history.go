package storage

import (
 "context"
 "sort"
 "github.com/Parsa-Emami/Privattice/internal/contracts"
 "github.com/Parsa-Emami/Privattice/internal/inventory"
 "github.com/Parsa-Emami/Privattice/internal/retention"
)

// History reads only directory-flushed operation receipts. It resolves the
// referenced immutable objects; corrupt/missing bytes never look like success.
func(s *FileStore)History(ctx context.Context,q inventory.HistoryRequest)(inventory.HistoryPage,error){
 if !q.Valid(){return inventory.HistoryPage{},ErrNotFound}
 if ctx==nil{ctx=context.Background()}
 ctx,cancel:=context.WithTimeout(ctx,contracts.MaxValidationDuration);defer cancel()
 if err:=ctx.Err();err!=nil{return inventory.HistoryPage{},err}
 s.gate.RLock()
 if s.closed{s.gate.RUnlock();return inventory.HistoryPage{},ErrClosed}
 s.mu.RLock()
 if s.retentionPending{s.mu.RUnlock();s.gate.RUnlock();return inventory.HistoryPage{},retention.ErrPending}
 ops:=make([]operationRecord,0)
 for _,op:=range s.state.Operations{
  if _,expired:=s.retired[retiredKey(op.TenantID,op.SnapshotID)];expired{continue}
  if op.TenantID==q.TenantID&&op.Revision<=s.durableRevision&&(q.BeforeRevision==0||op.Revision<uint64(q.BeforeRevision)){ops=append(ops,op)}
 }
 s.mu.RUnlock();s.gate.RUnlock()
 sort.Slice(ops,func(i,j int)bool{return ops[i].Revision>ops[j].Revision})
 out:=inventory.HistoryPage{SchemaVersion:1,HistoryVersion:inventory.HistoryVersion,TenantID:q.TenantID,Entries:[]inventory.HistoryEntry{}}
 more:=len(ops)>q.Limit;if more{ops=ops[:q.Limit]}
 for _,op:=range ops{
  if err:=ctx.Err();err!=nil{return inventory.HistoryPage{},err}
  stored,err:=s.Load(ctx,q.TenantID,op.SnapshotID);if err!=nil{return inventory.HistoryPage{},err}
  snap,c:=stored.Snapshot,stored.Commit
  if c.SnapshotSHA256!="sha256:"+op.SnapshotSHA256||c.Revision>op.Revision||snap.TenantID!=q.TenantID||snap.SnapshotID!=op.SnapshotID{return inventory.HistoryPage{},ErrCorrupt}
  row:=inventory.HistoryEntry{OperationID:op.OperationID,Revision:op.Revision,CommittedAt:op.CommittedAt,SnapshotID:op.SnapshotID,SnapshotSHA256:c.SnapshotSHA256,SnapshotRevision:c.Revision,SourceID:snap.Source.SourceID,SourceType:snap.Source.SourceType,RecordSetID:snap.Source.RecordSetID,ObservedAt:snap.ObservedAt,EntityCount:len(snap.Entities),RelationshipCount:len(snap.Relationships),MissingContext:[]string{"LIVE_POLICY_CONTEXT_UNAVAILABLE","RESOURCE_CRITICALITY_UNAVAILABLE","SOURCE_COVERAGE_UNVERIFIED"}}
  for _,e:=range snap.Entities{if e.Kind=="resource"{row.ResourceCount++}}
  for _,e:=range snap.Relationships{if e.Kind=="grants"{row.GrantCount++}}
  if row.ResourceCount==0{row.MissingContext=append(row.MissingContext,"NO_RESOURCES_RECORDED")}
  if row.GrantCount==0{row.MissingContext=append(row.MissingContext,"NO_GRANTS_RECORDED")}
  out.Entries=append(out.Entries,row)
 }
 if more{out.NextBeforeRevision=out.Entries[len(out.Entries)-1].Revision}
 if err:=ctx.Err();err!=nil{return inventory.HistoryPage{},err}
 return out,nil
}
