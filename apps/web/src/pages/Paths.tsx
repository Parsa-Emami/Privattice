import {useEffect,useId,useRef,useState} from 'react';
import {ReportPanel} from './Report';
import {RedactedReportPanel} from './RedactedReport';
import {queryPaths,type PathQueryResult,type ProjectionSummary,type RiskScore} from '../lib/engine-client';

function Score({score,rank}:{score:RiskScore;rank:number}){
 return <div><strong>Rank {rank} · Risk priority {score.points}/100</strong><p>Adjusted confidence: {(score.confidence_bps/100).toFixed(2)}%</p><details><summary>Score explanation</summary>{score.factors.map(f=><p key={f.code}>{f.code}: {f.points}/{f.max_points} — {f.explanation}</p>)}{score.missing_facts.map(f=><p key={f.code}>{f.code}: −{f.confidence_penalty_bps/100} percentage points of evidence coverage — {f.explanation}</p>)}</details></div>;
}
function PathResults({result,projection,bounds}:{result:PathQueryResult;projection:ProjectionSummary;bounds:{depth:number;limit:number;expanded:number;deadline:number}}){
 const [view,setView]=useState<'cards'|'table'>('cards');
 const [page,setPage]=useState(0);
 const prefix=useId();
 const coverageId=prefix+'-coverage';
 const evidenceId=(index:number)=>prefix+'-path-'+index;
 const ranked=result.ranking.status==='complete'?result.ranking.entries.map(entry=>({index:entry.path_index,entry})):result.paths.map((_,index)=>({index,entry:null}));
 const visible=ranked.slice(page*10,(page+1)*10);
 const jump=(event:React.MouseEvent<HTMLAnchorElement>,id:string)=>{
  event.preventDefault();const target=document.getElementById(id);target?.focus();target?.scrollIntoView({block:'nearest'});
 };
 const links=(index:number)=><p className="path-links"><a href={'#'+evidenceId(index)} onClick={event=>jump(event,evidenceId(index))}>Path {index+1} provenance</a>{' · '}<a href={'#'+coverageId} onClick={event=>jump(event,coverageId)}>Path {index+1} search coverage</a></p>;
 return <div className="path-results" aria-live="polite">
 <section id={coverageId} tabIndex={-1} aria-label="Path search coverage">
 <h4>Search coverage</h4><p>{result.status==='partial'?'Partial result — '+result.truncation_reason:'Complete bounded search'} · {result.paths.length} potential paths</p>
 <p>{result.expanded_vertices} expansions · {result.examined_edges} examined edges</p>
 <p>Requested bounds: depth {bounds.depth} · paths {bounds.limit} · expansions {bounds.expanded} · deadline {bounds.deadline} ms · edge ceiling 50000.</p>
 <p>Snapshot: {projection.snapshot_id} · revision {projection.snapshot_revision} · tenant {projection.tenant_id}</p>
 <p>Snapshot digest: <code>{projection.snapshot_sha256}</code></p><p>Edge hash: <code>{projection.edge_set_hash}</code></p>
 <p>{result.truncated?'Incomplete coverage: omitted paths may exist. No absence-of-access conclusion.':'Search completed within these bounds; not effective access or live policy proof.'}</p>
 {result.cycle_report_truncated&&<p>Cycle evidence sample capped at 256 records.</p>}
 {result.cycle_edges_ignored_for_revisit.length>0&&<details><summary>Cycle edges ignored ({result.cycle_edges_ignored_for_revisit.length})</summary><ul>{result.cycle_edges_ignored_for_revisit.map(id=><li key={id}><code>{id}</code></li>)}</ul></details>}
 <p>Ranking model: {result.ranking.weight_version} · heuristic priority, not probability of compromise.</p>
 {result.ranking.status==='unavailable'&&<p>Risk ranking unavailable — {result.ranking.reason}. Showing unranked paths.</p>}
 {result.ranking.coverage==='partial_returned_paths'&&<p>Ranking covers returned paths only, not the global highest-risk paths.</p>}
 </section>
 <div role="group" aria-label="Path display mode"><button type="button" aria-pressed={view==='cards'} onClick={()=>setView('cards')}>Path cards</button><button type="button" aria-pressed={view==='table'} onClick={()=>setView('table')}>Keyboard table</button></div>
 {ranked.length===0?<p>No potential paths returned by this search.</p>:<>
 {view==='cards'?visible.map(({index,entry})=>{const path=result.paths[index];return <article key={index}><h4>Path {index+1}</h4><p>{path.entity_ids.join(' → ')}</p><p>Permission: {path.permission} · Confidence: {path.confidence}</p><p>Assertions: {path.relationship_ids.join(' · ')}</p><p>Source records: {path.provenance_record_refs.join(' · ')}</p>{entry&&<Score score={entry.score} rank={entry.rank}/>}{links(index)}</article>}):
 <div className="path-table-scroll" tabIndex={0} role="region" aria-label="Scrollable potential paths table"><table><caption>Returned potential access paths — not authorization decisions</caption><thead><tr><th scope="col">Path</th><th scope="col">Permission and confidence</th><th scope="col">Risk priority</th><th scope="col">Evidence and coverage</th></tr></thead><tbody>{visible.map(({index,entry})=>{const path=result.paths[index];return <tr key={index}><th scope="row">Path {index+1}<br/>{path.entity_ids.join(' → ')}</th><td>Permission: {path.permission}<br/>Confidence: {path.confidence}</td><td>{entry?<Score score={entry.score} rank={entry.rank}/>:'Unranked'}</td><td>{links(index)}</td></tr>})}</tbody></table></div>}
 <p>Paths {page*10+1}–{Math.min((page+1)*10,ranked.length)} of {ranked.length}</p><button disabled={page===0} onClick={()=>setPage(p=>p-1)}>Previous paths</button><button disabled={(page+1)*10>=ranked.length} onClick={()=>setPage(p=>p+1)}>Next paths</button>
 <section aria-label="Path provenance records"><h4>Path provenance records</h4>{visible.map(({index})=>{const path=result.paths[index];return <article id={evidenceId(index)} tabIndex={-1} key={index}><h5>Path {index+1} source evidence</h5><p>Bound to saved snapshot {projection.snapshot_id}, revision {projection.snapshot_revision}.</p><ol>{path.relationship_ids.map((id,i)=><li key={id}><p>{path.entity_ids[i]} → {path.entity_ids[i+1]}</p><p>Assertion: <code>{id}</code> · Source record: <code>{path.provenance_record_refs[i]}</code></p></li>)}</ol><a href={'#'+coverageId} onClick={event=>jump(event,coverageId)}>Review search coverage</a></article>})}</section></>}
 </div>;
}
export function PathPanel({projection,apiBasePath}:{projection:ProjectionSummary;apiBasePath:string}){
  const [source,setSource]=useState('');
  const [target,setTarget]=useState('');
  const [depth,setDepth]=useState(6);
  const [limit,setLimit]=useState(100);
  const [expanded,setExpanded]=useState(10000);
  const [deadline,setDeadline]=useState(2000);
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<PathQueryResult|null>(null);
  const [error,setError]=useState('');
  const [resultKey,setResultKey]=useState(0);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>{active.current?.abort();},[]);
  async function run(){
    active.current?.abort();const controller=new AbortController();active.current=controller;
    setBusy(true);setResult(null);setError('');
    try{const value=await queryPaths(apiBasePath,projection,source.trim(),target.trim(),depth,limit,controller.signal,expanded,deadline);if(!controller.signal.aborted){setResult(value);setResultKey(k=>k+1);}}
    catch(reason){if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Path query failed.');}
    finally{if(active.current===controller)setBusy(false);}
  }
  return <section aria-label="Potential access paths" style={{overflowWrap:'anywhere'}}>
    <h3>Potential access paths</h3><p>Inventory evidence only — not an authorization decision.</p>
    <label>Source entity ID <input value={source} maxLength={128} disabled={busy} onChange={e=>{setSource(e.target.value);setResult(null);}}/></label>
    <label>Target resource ID <input value={target} maxLength={128} disabled={busy} onChange={e=>{setTarget(e.target.value);setResult(null);}}/></label>
    <label>Maximum depth <input type="number" min={1} max={6} value={depth} disabled={busy} onChange={e=>{setDepth(Number(e.target.value));setResult(null);}}/></label>
    <label>Maximum paths <input type="number" min={1} max={100} value={limit} disabled={busy} onChange={e=>{setLimit(Number(e.target.value));setResult(null);}}/></label>
    <label>Maximum expansions <input type="number" min={1} max={10000} value={expanded} disabled={busy} onChange={e=>{setExpanded(Number(e.target.value));setResult(null);}}/></label>
    <label>Deadline (ms) <input type="number" min={1} max={2000} value={deadline} disabled={busy} onChange={e=>{setDeadline(Number(e.target.value));setResult(null);}}/></label>
    <button disabled={busy||!Number.isInteger(expanded)||expanded<1||expanded>10000||!Number.isInteger(deadline)||deadline<1||deadline>2000||!source.trim()||!target.trim()||!Number.isInteger(depth)||depth<1||depth>6||!Number.isInteger(limit)||limit<1||limit>100} onClick={()=>void run()}>{busy?'Searching…':'Find potential paths'}</button>
    {busy&&<button onClick={()=>{active.current?.abort();setBusy(false);setError('Query cancelled.');}}>Cancel path query</button>}
    {error&&<p role="alert">{error}</p>}
    {result&&<><PathResults key={resultKey} result={result} projection={projection} bounds={{depth,limit,expanded,deadline}}/><ReportPanel key={resultKey} projection={projection} apiBasePath={apiBasePath} query={{source_entity_id:source.trim(),target_entity_id:target.trim(),max_depth:depth,max_paths:limit,max_expanded_vertices:expanded,deadline_ms:deadline}}/><RedactedReportPanel key={'redacted-'+resultKey} projection={projection} apiBasePath={apiBasePath} query={{source_entity_id:source.trim(),target_entity_id:target.trim(),max_depth:depth,max_paths:limit,max_expanded_vertices:expanded,deadline_ms:deadline}}/></>}
  </section>;
}
