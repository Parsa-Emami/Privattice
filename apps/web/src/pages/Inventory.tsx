import {useState,useRef,useEffect} from 'react';
import {fetchHistory,type HistoryPage} from '../lib/engine-client';
export type ImportAttempt={id:string;time:string;stage:'preview'|'validation'|'commit';status:'rejected'|'unconfirmed';reason:string};
function age(value:string){
 const seconds=Math.floor((Date.now()-Date.parse(value))/1000);
 if(seconds<0)return 'Observation timestamp is in the future';
 if(seconds<60)return 'Less than 1 minute old';
 if(seconds<3600)return Math.floor(seconds/60)+' minutes old';
 if(seconds<86400)return Math.floor(seconds/3600)+' hours old';
 return Math.floor(seconds/86400)+' days old';
}
export function Inventory({apiBasePath,attempts,latestTenant,enabled}:{apiBasePath:string;attempts:ImportAttempt[];latestTenant?:string;enabled:boolean}){
 const [tenant,setTenant]=useState('');const [page,setPage]=useState<HistoryPage|null>(null);const [error,setError]=useState('');const [busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 const scope=tenant||latestTenant||'';
 async function load(before:number){
  active.current?.abort();const controller=new AbortController();active.current=controller;
  setBusy(true);setError('');setPage(null);
  try{const result=await fetchHistory(apiBasePath,scope.trim(),before,controller.signal);if(!controller.signal.aborted)setPage(result);}
  catch(reason){if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'History unavailable.');}
  finally{if(active.current===controller)setBusy(false);}
 }
 return <section className="panel" aria-label="Inventory and import history" style={{overflowWrap:'anywhere'}}>
 <div className="eyebrow">Authoritative inventory</div><h2>Inventory and import history</h2>
 <p>Durable successful operations are loaded from verified saved inventory, not from the graph. Failed or unconfirmed attempts below are session-only, not persisted.</p>
 <label>Inventory tenant ID <input value={scope} maxLength={128} disabled={busy} onChange={e=>{setTenant(e.target.value);setPage(null);setError('');}}/></label>
 <button disabled={!enabled||busy||!scope.trim()} onClick={()=>void load(0)}>{busy?'Loading inventory…':'Load import history'}</button>
 {error&&<p role="alert">{error}</p>}
 {page&&<div aria-live="polite">{page.entries.length===0?<p>No durable imports for this tenant.</p>:page.entries.map(e=><article key={e.operation_id}>
 <h3>{e.snapshot_id}</h3><p>Committed · operation {e.operation_id} · revision {e.revision}</p>
 <p>Source: {e.source_id} ({e.source_type}) · record set: {e.record_set_id}</p>
 <p>Observed: {e.observed_at} · {age(e.observed_at)}</p><p>Committed at: {e.committed_at} · snapshot revision {e.snapshot_revision}</p>
 <p>{e.entity_count} entities · {e.relationship_count} relationships · {e.resource_count} resources · {e.grant_count} grants</p>
 <p>Snapshot digest: <code>{e.snapshot_sha256}</code></p>
 <p>Missing or unverified context: {e.missing_context.join(' · ')}</p>
 </article>)}
 <button disabled={busy||page.next_before_revision===0} onClick={()=>void load(page.next_before_revision)}>Older imports</button></div>}
 <h3>Unsuccessful or unconfirmed attempts in this tab</h3><p>These entries are not durable commit receipts. For an unconfirmed save, retry the same operation ID to reconcile the outcome.</p>
 {attempts.length===0?<p>No unsuccessful attempts in this tab.</p>:attempts.map(a=><article key={a.id}><p>{a.stage} · {a.status} · {a.time}</p><p>{a.reason}</p></article>)}
 </section>;
}
