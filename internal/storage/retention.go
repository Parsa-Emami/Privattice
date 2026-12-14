package storage

import(
 "bytes"
 "context"
 "encoding/json"
 "errors"
 "os"
 "path/filepath"
 "sort"
 "time"

 "github.com/Parsa-Emami/Privattice/internal/retention"
)
const retentionFile="retention.json"
type retiredPayload struct{
 SchemaVersion int `json:"schema_version"`
 Entries []retention.Entry `json:"entries"`
}
type retiredEnvelope struct{
 Payload json.RawMessage `json:"payload"`
 SHA256 string `json:"sha256"`
}
func retiredKey(tenant,snapshot string)string{return tenant+"\x00"+snapshot}
func recordEntry(r snapshotRecord)retention.Entry{return retention.Entry{TenantID:r.TenantID,SnapshotID:r.SnapshotID,SHA256:"sha256:"+r.SHA256,Revision:r.Revision,Bytes:r.Bytes,CommittedAt:r.CommittedAt}}
func sortedRetired(m map[string]retention.Entry)[]retention.Entry{
 out:=make([]retention.Entry,0,len(m));for _,e:=range m{out=append(out,e)}
 sort.Slice(out,func(i,j int)bool{return retiredKey(out[i].TenantID,out[i].SnapshotID)<retiredKey(out[j].TenantID,out[j].SnapshotID)})
 return out
}
func encodeRetired(m map[string]retention.Entry)([]byte,error){
 payload,err:=json.Marshal(retiredPayload{1,sortedRetired(m)});if err!=nil{return nil,err}
 return json.Marshal(retiredEnvelope{payload,retention.Digest(payload)})
}
func readRetired(root string,state manifestPayload)(map[string]retention.Entry,error){
 out:=map[string]retention.Entry{};path:=filepath.Join(root,retentionFile)
 info,err:=os.Lstat(path);if errors.Is(err,os.ErrNotExist){return out,nil}
 if err!=nil||!info.Mode().IsRegular()||info.Mode().Perm()&0077!=0||info.Size()>MaxManifestBytes{return nil,ErrCorrupt}
 raw,err:=os.ReadFile(path);if err!=nil||int64(len(raw))>MaxManifestBytes{return nil,ErrCorrupt}
 var envelope retiredEnvelope;var p retiredPayload
 if decodeStrict(raw,&envelope)!=nil||envelope.SHA256!=retention.Digest(envelope.Payload)||decodeStrict(envelope.Payload,&p)!=nil||p.SchemaVersion!=1||len(p.Entries)>MaxSnapshots{return nil,ErrCorrupt}
 for _,e:=range p.Entries{
  key:=retiredKey(e.TenantID,e.SnapshotID);record:=findSnapshot(state,e.TenantID,e.SnapshotID)
  if _,exists:=out[key];exists||record==nil||recordEntry(*record)!=e{return nil,ErrCorrupt}
  out[key]=e
 }
 canonical,err:=encodeRetired(out);if err!=nil||!bytes.Equal(raw,canonical){return nil,ErrCorrupt}
 return out,nil
}
// All callers hold maintenance (exclusive). The commit log remains immutable;
// expired snapshot IDs and operation IDs cannot be reused.
func(s *FileStore)retentionPlan(ctx context.Context,q retention.Request)(retention.Plan,error){
 cutoff,err:=q.Validate(time.Now());if err!=nil{return retention.Plan{},err}
 if err:=ctx.Err();err!=nil{return retention.Plan{},err}
 s.mu.RLock();state:=cloneManifest(s.state);durable:=s.durableRevision;retired:=sortedRetired(s.retired);pending:=s.retentionPending;s.mu.RUnlock()
 if pending{return retention.Plan{},retention.ErrPending}
 if state.Revision!=durable{return retention.Plan{},retention.ErrPending}
 disk,err:=readManifest(filepath.Join(s.root,"manifest.json"));if err!=nil{return retention.Plan{},err}
 expected,err:=encodeManifest(state);if err!=nil{return retention.Plan{},err}
 actual,err:=encodeManifest(disk);if err!=nil||!bytes.Equal(expected,actual){return retention.Plan{},ErrCorrupt}
 onDisk,err:=readRetired(s.root,state);if err!=nil{return retention.Plan{},err}
 l1,err:=json.Marshal(retired);if err!=nil{return retention.Plan{},err}
 l2,err:=json.Marshal(sortedRetired(onDisk));if err!=nil||!bytes.Equal(l1,l2){return retention.Plan{},ErrCorrupt}
 p:=retention.Plan{SchemaVersion:1,Version:retention.Version,Request:q,ManifestRevision:state.Revision,ManifestSHA256:retention.Digest(expected),LedgerSHA256:retention.Digest(l1),Entries:[]retention.Entry{}}
 candidates:=[]retention.Entry{}
 for _,rec:=range state.Snapshots{
  if err:=ctx.Err();err!=nil{return retention.Plan{},err}
  if rec.TenantID!=q.TenantID{continue}
  if _,ok:=onDisk[retiredKey(rec.TenantID,rec.SnapshotID)];ok{continue}
  t,err:=time.Parse(time.RFC3339Nano,rec.CommittedAt);if err!=nil{return retention.Plan{},ErrCorrupt}
  if t.Before(cutoff){candidates=append(candidates,recordEntry(rec))}
 }
 sort.Slice(candidates,func(i,j int)bool{return candidates[i].Revision<candidates[j].Revision})
 p.More=len(candidates)>retention.MaxBatch
 if p.More{candidates=candidates[:retention.MaxBatch]}
 for _,e:=range candidates{
  if err:=verifyObjectBytes(ctx,filepath.Join(s.objectsDir,e.SHA256[7:]+".json"),e.SHA256[7:],e.Bytes);err!=nil{return retention.Plan{},err}
 }
 p.Entries=candidates;p.PlanSHA256,err=p.Hash();return p,err
}
func(s *FileStore)PlanRetention(ctx context.Context,q retention.Request)(retention.Plan,error){
 if ctx==nil{ctx=context.Background()}
 s.gate.RLock();defer s.gate.RUnlock();if s.closed{return retention.Plan{},ErrClosed}
 s.maintenance.Lock();defer s.maintenance.Unlock()
 return s.retentionPlan(ctx,q)
}
func(s *FileStore)ApplyRetention(ctx context.Context,q retention.Request,confirmation string)(retention.Result,error){
 if ctx==nil{ctx=context.Background()}
 s.gate.RLock();defer s.gate.RUnlock();if s.closed{return retention.Result{},ErrClosed}
 s.maintenance.Lock();defer s.maintenance.Unlock()
 p,err:=s.retentionPlan(ctx,q);if err!=nil{return retention.Result{},err}
 if confirmation!=p.PlanSHA256{return retention.Result{},retention.ErrStale}
 result:=retention.Result{SchemaVersion:1,PlanSHA256:confirmation}
 if len(p.Entries)==0{return result,nil}
 s.mu.RLock();next:=make(map[string]retention.Entry,len(s.retired)+len(p.Entries));for k,e:=range s.retired{next[k]=e};s.mu.RUnlock()
 for _,e:=range p.Entries{next[retiredKey(e.TenantID,e.SnapshotID)]=e}
 raw,err:=encodeRetired(next);if err!=nil{return retention.Result{},err};if int64(len(raw))>MaxManifestBytes{return retention.Result{},ErrCapacity}
 file,err:=os.CreateTemp(s.root,".retention-");if err!=nil{return retention.Result{},err};name:=file.Name();defer os.Remove(name)
 if err:=file.Chmod(0600);err!=nil{_=file.Close();return retention.Result{},err}
 if err:=writeAll(file,raw);err!=nil{_=file.Close();return retention.Result{},err}
 if err:=file.Sync();err!=nil{_=file.Close();return retention.Result{},err}
 if err:=file.Close();err!=nil{return retention.Result{},err}
 if err:=ctx.Err();err!=nil{return retention.Result{},err}
 if err:=s.fault("retention.before_publish");err!=nil{return retention.Result{},err}
 if err:=os.Rename(name,filepath.Join(s.root,retentionFile));err!=nil{return retention.Result{},err}
 // Never unlink an object before the expiry record is durable.
 s.mu.Lock();s.retired=next;s.retentionPending=true;s.mu.Unlock()
 if err:=s.fault("retention.after_publish");err!=nil{return retention.Result{},retention.ErrPending}
 if err:=syncDirectory(s.root);err!=nil{return retention.Result{},retention.ErrPending}
 if err:=s.fault("retention.after_sync");err!=nil{return retention.Result{},retention.ErrPending}
 result.Expired=len(p.Entries)
 for _,e:=range p.Entries{
  // The digest includes tenant and snapshot ID; nevertheless protect any
  // remaining live reference before unlinking an immutable object.
  live:=false;s.mu.RLock()
  for _,rec:=range s.state.Snapshots{if rec.SHA256==e.SHA256[7:]{if _,ok:=next[retiredKey(rec.TenantID,rec.SnapshotID)];!ok{live=true;break}}}
  s.mu.RUnlock()
  if live{continue}
  path:=filepath.Join(s.objectsDir,e.SHA256[7:]+".json")
  info,err:=os.Lstat(path)
  if err!=nil||!info.Mode().IsRegular()||info.Mode().Perm()&0077!=0{return retention.Result{},retention.ErrPending}
  if err:=os.Remove(path);err!=nil{return retention.Result{},retention.ErrPending}
  result.ObjectsRemoved++
 }
 if err:=syncDirectory(s.objectsDir);err!=nil{return retention.Result{},retention.ErrPending}
 s.mu.Lock();s.retentionPending=false;s.mu.Unlock()
 return result,nil
}
