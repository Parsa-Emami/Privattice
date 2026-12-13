import {useEffect,useRef,useState} from 'react';
import {simulateRemoval,type Reachability,type ProjectionSummary,type SimulationResult} from '../lib/engine-client';

function TargetList({ids,label}:{ids:string[];label:string}){
 const [page,setPage]=useState(0);
 return <div aria-label={label}><h5>{label}</h5>{ids.length===0?<p>No targets returned in this list.</p>:<><ul>{ids.slice(page*20,(page+1)*20).map(id=><li key={id}><code>{id}</code></li>)}</ul><p>Showing {page*20+1}–{Math.min((page+1)*20,ids.length)} of {ids.length}</p><button disabled={page===0} onClick={()=>setPage(p=>p-1)}>Previous {label.toLowerCase()}</button><button disabled={(page+1)*20>=ids.length} onClick={()=>setPage(p=>p+1)}>Next {label.toLowerCase()}</button></>}</div>;
}
function Pass({label,pass,hypothetical}:{label:string;pass:Reachability;hypothetical:boolean}){
 return <section aria-label={label} className="remediation-pass"><h4>{label}</h4>
 <p>{hypothetical?'After':'Before'}: {pass.reachable_targets.length} {hypothetical?'hypothetical':'inventory-derived'} reachable targets · {pass.status}</p>
 <p>{pass.status==='partial'?'Incomplete — '+pass.truncation_reason:'Completed within requested bounds'}</p>
 <p>{pass.expanded_vertices} expansions · {pass.examined_edges} examined edges</p>
 <TargetList label={hypothetical?'Hypothetical targets':'Baseline targets'} ids={pass.reachable_targets}/>
 </section>;
}
function Comparison({result,projection,bounds}:{result:SimulationResult;projection:ProjectionSummary;bounds:{depth:number;expansions:number;deadline:number}}){
 const complete=result.changed_targets_known;
 return <div aria-live="polite" className="remediation-comparison">
 <p><strong>{result.status==='complete'?'Complete simulation':'Partial simulation — '+result.truncation_reason}</strong></p>
 <p>Original inventory unchanged · not an authorization decision.</p>
 <section aria-label="Observed inventory facts"><h4>Observed inventory facts — saved snapshot</h4>
 <p>Tenant: {projection.tenant_id} · Snapshot: {projection.snapshot_id} · Revision: {projection.snapshot_revision}</p>
 <p>Source snapshot digest: <code>{result.source_snapshot_digest}</code></p><p>Original edge hash: <code>{result.original_edge_set_hash}</code></p>
 <p>{projection.vertex_count} recorded entities · {projection.edge_count} recorded relationships. These are saved assertions, not proof of current permissions.</p></section>
 <section aria-label="Hypothetical change"><h4>Hypothetical change — not applied</h4><p>Analysis source: <code>{result.source_entity_id}</code></p><p>Masked relationship IDs:</p><ul>{result.removed_relationship_ids.map(id=><li key={id}><code>{id}</code></li>)}</ul><p>Projected edge hash: <code>{result.projected_edge_set_hash}</code></p><p>No provider or storage write. The projected hash is not a committed snapshot receipt.</p></section>
 <p>Requested bounds: depth {bounds.depth} · {bounds.expansions} expansions per pass · shared {bounds.deadline} ms deadline · 50000 examined edges per pass.</p>
 <div className="remediation-grid"><Pass label="Baseline analysis — inventory-derived" pass={result.before} hypothetical={false}/><Pass label="Projected analysis — hypothetical" pass={result.after} hypothetical/></div>
 <section aria-label="Hypothetical impact"><h4>Hypothetical impact — not applied</h4>
 {complete?<><p>Lost reachable targets: {result.lost_reachable_targets.length}</p><p>Retained reachable targets: {result.after.reachable_targets.length}</p><p>Gained reachable targets: {result.gained_reachable_targets.length}</p><TargetList label="Lost targets" ids={result.lost_reachable_targets}/><p>{result.lost_reachable_targets.length===0?'No loss of resource reachability in this bounded comparison; alternate paths or unchanged reachability may remain.':'These targets would no longer be reachable in this bounded model.'} No actual access revocation is asserted.</p></>:<p>Changed targets unknown: incomplete search cannot prove loss of reachability. Observed and hypothetical target lists may both be incomplete; no delta is reported.</p>}
 </section></div>;
}
export function SimulationPanel({projection,apiBasePath}:{projection:ProjectionSummary;apiBasePath:string}){
  const [source,setSource]=useState('');
  const [removed,setRemoved]=useState('');
  const [depth,setDepth]=useState(6);
  const [expansions,setExpansions]=useState(10000);
  const [deadline,setDeadline]=useState(2000);
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<SimulationResult|null>(null);
  const [error,setError]=useState('');
  const [runKey,setRunKey]=useState(0);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function run(){
    active.current?.abort();const controller=new AbortController();active.current=controller;
    setBusy(true);setResult(null);setError('');
    try{const value=await simulateRemoval(apiBasePath,projection,source.trim(),removed.split(',').map(x=>x.trim()).filter(Boolean),depth,expansions,deadline,controller.signal);if(!controller.signal.aborted){setResult(value);setRunKey(k=>k+1);}}
    catch(reason){if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Simulation failed.');}
    finally{if(active.current===controller)setBusy(false);}
  }
  const removalIDs=removed.split(',').map(x=>x.trim()).filter(Boolean);
  const validID=(id:string)=>/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/.test(id);
  const validRemoval=removalIDs.length>=1&&removalIDs.length<=8&&removalIDs.every(validID)&&new Set(removalIDs).size===removalIDs.length;
  return <section aria-label="Non-destructive simulation" style={{overflowWrap:'anywhere'}}>
    <h3>What-if relationship removal</h3><p>Hypothetical potential reachability only; no grants are changed.</p>
    <label>Simulation source ID <input value={source} maxLength={128} disabled={busy} onChange={e=>{setSource(e.target.value);setResult(null);}}/></label>
    <label>Relationships to remove (comma-separated) <input value={removed} maxLength={1032} disabled={busy} onChange={e=>{setRemoved(e.target.value);setResult(null);}}/></label>
    <p className="muted">Choose 1–8 distinct existing relationship IDs. This only masks them in memory.</p>
    {removed.trim()&&!validRemoval&&<p>Enter between one and eight distinct valid relationship IDs.</p>}
    <label>Simulation depth <input type="number" min={1} max={6} value={depth} disabled={busy} onChange={e=>{setDepth(Number(e.target.value));setResult(null);}}/></label>
    <label>Simulation expansions per pass <input type="number" min={1} max={10000} value={expansions} disabled={busy} onChange={e=>{setExpansions(Number(e.target.value));setResult(null);}}/></label>
    <label>Simulation deadline (ms) <input type="number" min={1} max={2000} value={deadline} disabled={busy} onChange={e=>{setDeadline(Number(e.target.value));setResult(null);}}/></label>
    <button disabled={busy||!validID(source.trim())||!validRemoval||!Number.isInteger(depth)||depth<1||depth>6||!Number.isInteger(expansions)||expansions<1||expansions>10000||!Number.isInteger(deadline)||deadline<1||deadline>2000} onClick={()=>void run()}>{busy?'Simulating…':'Simulate removal'}</button>
    {busy&&<button onClick={()=>{active.current?.abort();setBusy(false);setError('Simulation cancelled.');}}>Cancel simulation</button>}
    {error&&<p role="alert">{error} No completed comparison is available.</p>}
    {result&&<Comparison result={result} projection={projection} bounds={{depth,expansions,deadline}} key={runKey}/>}
  </section>;
}
