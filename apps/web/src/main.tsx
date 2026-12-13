import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import project from './generated/project.json';
import { validateRuntimeConfig } from './lib/runtime-config.mjs';
import { inspectJson } from './lib/preview.mjs';
import { ownerFetch, authenticateOwner, clearOwnerToken, compareSnapshots, type SnapshotDiff, simulateRemoval, type SimulationResult, resolveConflict, type ConflictResolution, type ResolutionReference, queryPaths, type PathQueryResult, buildProjection, commitSnapshot, fetchEngineMeta, serializeInventoryRequest, type ProjectionSummary, type EngineMeta, type SnapshotCommitResponse } from './lib/engine-client';
import './styles.css';
import {Inventory,type ImportAttempt} from './pages/Inventory';

type Runtime = { projectId: string; apiBasePath: string; engineEnabled: false; maxPreviewBytes: number };
type EngineState = { state: 'checking' | 'ready' | 'unavailable'; meta?: EngineMeta };
type Route = 'workspace' | 'roadmap';
type Assertion = {
  id: string; kind: string; from: string; to: string; tenant_id: string; effect: string; permission: string | null;
  provenance: { source_id: string; record_ref: string; observed_at: string };
  confidence: { score: number; label: string; basis: string }; conflicting: boolean;
};
type Inspection = { assertions: Assertion[]; conflict_group_count: number; authorization_decision: false };
function ProvenancePanel({ inspection }: { inspection: Inspection }) {
  const [page, setPage] = useState(0);
  const [onlyConflicts, setOnlyConflicts] = useState(false);
  const assertions = onlyConflicts ? inspection.assertions.filter(a => a.conflicting) : inspection.assertions;
  const pages = Math.max(1, Math.ceil(assertions.length / 20));
  const current = Math.min(page, pages - 1);
  return <section aria-label="Assertion provenance" style={{ overflowWrap: 'anywhere' }}>
    <h3>Assertion provenance</h3>
    <p>{inspection.conflict_group_count} conflicting grant groups · {inspection.assertions.length} assertions</p>
    <p className="muted">Source assertions only; not an authorization decision.</p>
    <label><input type="checkbox" checked={onlyConflicts} onChange={e => { setOnlyConflicts(e.target.checked); setPage(0); }}/> Show conflicting assertions only</label>
    {assertions.slice(current * 20, (current + 1) * 20).map(a => <article key={a.id}>
      <h4><code>{a.id}</code></h4>
      <p>{a.effect} · {a.from} → {a.to} · {a.permission ?? 'membership'}{a.conflicting ? ' · Conflicting assertion' : ''}</p>
      <p>Tenant: {a.tenant_id} · Source: {a.provenance.source_id} · Record: {a.provenance.record_ref}</p>
      <p>Observed: {a.provenance.observed_at} · Confidence: {a.confidence.score} ({a.confidence.label}; {a.confidence.basis})</p>
    </article>)}
    <p>Page {current + 1} of {pages}</p>
    <button disabled={current === 0} onClick={() => setPage(current - 1)}>Previous assertions</button>
    <button disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>Next assertions</button>
  </section>;
}
function DiffPanel({commit,apiBasePath}:{commit:SnapshotCommitResponse['result'];apiBasePath:string}){
 const [id,setId]=useState('');const [hash,setHash]=useState('');const [busy,setBusy]=useState(false);const [result,setResult]=useState<SnapshotDiff|null>(null);const [error,setError]=useState('');const [page,setPage]=useState(0);
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 async function run(){
  const controller=new AbortController();active.current=controller;setBusy(true);setResult(null);setError('');setPage(0);
  try{const value=await compareSnapshots(apiBasePath,commit.tenant_id,{snapshot_id:id.trim(),snapshot_sha256:hash.trim()},{snapshot_id:commit.snapshot_id,snapshot_sha256:commit.snapshot_sha256},controller.signal);if(!controller.signal.aborted)setResult(value);}
  catch(reason){if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Comparison failed.');}
  finally{if(active.current===controller)setBusy(false);}
 }
 const entries=result?[...result.added.map(e=>({type:'Added',...e})),...result.removed.map(e=>({type:'Removed',...e})),...result.evidence_changed.map(e=>({type:'Evidence changed',...e}))]:[];
 return <section aria-label="Snapshot comparison" style={{overflowWrap:'anywhere'}}><h3>Compare saved snapshots</h3><p>Compare an earlier saved snapshot against the current saved snapshot from the same tenant and source. Assertion differences are not effective access changes.</p>
 <label>Earlier snapshot ID <input value={id} maxLength={128} disabled={busy} onChange={e=>{setId(e.target.value);setResult(null);}}/></label>
 <label>Earlier snapshot SHA-256 <input value={hash} maxLength={71} disabled={busy} onChange={e=>{setHash(e.target.value);setResult(null);}}/></label>
 <button disabled={busy||!id.trim()||!/^sha256:[a-f0-9]{64}$/.test(hash.trim())} onClick={()=>void run()}>{busy?'Comparing…':'Compare snapshots'}</button>
 {error&&<p role="alert">{error}</p>}
 {result&&<div aria-live="polite"><p>Added: {result.added.length} · Removed: {result.removed.length} · Evidence changed: {result.evidence_changed.length} · Unchanged: {result.unchanged}</p><p>{result.semantic_changed?'Semantic assertion changes detected':'No semantic assertion changes'} · Original inventory unchanged.</p>
 {entries.slice(page*20,(page+1)*20).map(e=><article key={JSON.stringify(e.edge)}><p>{e.type}: {e.edge.kind} · {e.edge.effect} · {e.edge.permission||'membership'}</p><p>{e.edge.from} → {e.edge.to}</p>{e.before&&<p>Before evidence: {e.before.count} · <code>{e.before.sha256}</code></p>}{e.after&&<p>After evidence: {e.after.count} · <code>{e.after.sha256}</code></p>}</article>)}
 <button disabled={page===0} onClick={()=>setPage(page-1)}>Previous changes</button><button disabled={(page+1)*20>=entries.length} onClick={()=>setPage(page+1)}>Next changes</button></div>}</section>;
}
function ConflictPanel({commit,apiBasePath}:{commit:SnapshotCommitResponse['result'];apiBasePath:string}){
  const [from,setFrom]=useState('');
  const [to,setTo]=useState('');
  const [permission,setPermission]=useState('read');
  const [sources,setSources]=useState('');
  const [additional,setAdditional]=useState('');
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<ConflictResolution|null>(null);
  const [error,setError]=useState('');
  const [page,setPage]=useState(0);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function run(){
    setBusy(true);setResult(null);setError('');setPage(0);
    const controller=new AbortController();active.current=controller;
    try{
      const refs:ResolutionReference[]=[{snapshot_id:commit.snapshot_id,snapshot_sha256:commit.snapshot_sha256}];
      for(const line of additional.split('\n').filter(x=>x.trim())){
        const parts=line.trim().split(/\s+/);if(parts.length!==2)throw new Error('Each additional reference needs a snapshot ID and SHA-256 digest.');
        refs.push({snapshot_id:parts[0],snapshot_sha256:parts[1]});
      }
      const precedence=sources.split(',').map(x=>x.trim()).filter(Boolean);
      const value=await resolveConflict(apiBasePath,commit.tenant_id,from.trim(),to.trim(),permission.trim(),precedence,refs,controller.signal);
      if(!controller.signal.aborted)setResult(value);
    }catch(reason){if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Resolution failed.');}
    finally{if(active.current===controller)setBusy(false);}
  }
  return <section aria-label="Conflict resolution" style={{overflowWrap:'anywhere'}}>
    <h3>Resolve conflicting assertions</h3><p>Compare saved inventory evidence for one grant. Source order is explicit and does not grant or revoke access.</p>
    <label>Grant origin ID <input value={from} maxLength={128} disabled={busy} onChange={e=>{setFrom(e.target.value);setResult(null);}}/></label>
    <label>Grant target ID <input value={to} maxLength={128} disabled={busy} onChange={e=>{setTo(e.target.value);setResult(null);}}/></label>
    <label>Grant permission <input value={permission} maxLength={128} disabled={busy} onChange={e=>{setPermission(e.target.value);setResult(null);}}/></label>
    <label>Source precedence (highest first, comma-separated) <input value={sources} maxLength={1024} disabled={busy} onChange={e=>{setSources(e.target.value);setResult(null);}}/></label>
    <label>Additional saved snapshots (ID and digest per line) <textarea value={additional} maxLength={2048} disabled={busy} onChange={e=>{setAdditional(e.target.value);setResult(null);}}/></label>
    <button disabled={busy||!from.trim()||!to.trim()||!permission.trim()||!sources.trim()} onClick={()=>void run()}>{busy?'Resolving…':'Compare source assertions'}</button>
    {error&&<p role="alert">{error}</p>}
    {result&&<div aria-live="polite"><p>Resolution: {result.status} — {result.reason}</p>{result.preferred_effect&&<p>Preferred assertion: {result.preferred_effect} · {result.preferred_source}</p>}<p>{result.policy_version} · <code>{result.resolution_sha256}</code></p><p>Original evidence retained · not an authorization decision.</p>
    {result.evidence.slice(page*20,(page+1)*20).map(e=><article key={e.snapshot_id+':'+e.assertion.id}><p>{e.assertion.id} · {e.assertion.effect} · priority {e.priority}</p><p>Snapshot: {e.snapshot_id} · revision {e.snapshot_revision}</p><p>Source: {e.assertion.provenance.source_id} · Record: {e.assertion.provenance.record_ref}</p><p>Observed: {e.assertion.provenance.observed_at} · Confidence: {e.assertion.confidence.score} ({e.assertion.confidence.label}; {e.assertion.confidence.basis})</p></article>)}
    <p>Page {page+1} of {Math.ceil(result.evidence.length/20)}</p><button disabled={page===0} onClick={()=>setPage(page-1)}>Previous resolution evidence</button><button disabled={(page+1)*20>=result.evidence.length} onClick={()=>setPage(page+1)}>Next resolution evidence</button></div>}
  </section>;
}
function SimulationPanel({projection,apiBasePath}:{projection:ProjectionSummary;apiBasePath:string}){
  const [source,setSource]=useState('');
  const [removed,setRemoved]=useState('');
  const [depth,setDepth]=useState(6);
  const [expansions,setExpansions]=useState(10000);
  const [deadline,setDeadline]=useState(2000);
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<SimulationResult|null>(null);
  const [error,setError]=useState('');
  const [page,setPage]=useState(0);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function run(){
    active.current?.abort();const controller=new AbortController();active.current=controller;
    setBusy(true);setResult(null);setError('');setPage(0);
    try{const value=await simulateRemoval(apiBasePath,projection,source.trim(),removed.split(',').map(x=>x.trim()).filter(Boolean),depth,expansions,deadline,controller.signal);if(!controller.signal.aborted)setResult(value);}
    catch(reason){if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Simulation failed.');}
    finally{if(active.current===controller)setBusy(false);}
  }
  return <section aria-label="Non-destructive simulation" style={{overflowWrap:'anywhere'}}>
    <h3>What-if relationship removal</h3><p>Hypothetical potential reachability only; no grants are changed.</p>
    <label>Simulation source ID <input value={source} maxLength={128} disabled={busy} onChange={e=>{setSource(e.target.value);setResult(null);}}/></label>
    <label>Relationships to remove (comma-separated) <input value={removed} maxLength={1032} disabled={busy} onChange={e=>{setRemoved(e.target.value);setResult(null);}}/></label>
    <label>Simulation depth <input type="number" min={1} max={6} value={depth} disabled={busy} onChange={e=>{setDepth(Number(e.target.value));setResult(null);}}/></label>
    <label>Simulation expansions per pass <input type="number" min={1} max={10000} value={expansions} disabled={busy} onChange={e=>{setExpansions(Number(e.target.value));setResult(null);}}/></label>
    <label>Simulation deadline (ms) <input type="number" min={1} max={2000} value={deadline} disabled={busy} onChange={e=>{setDeadline(Number(e.target.value));setResult(null);}}/></label>
    <button disabled={busy||!source.trim()||!removed.trim()||!Number.isInteger(depth)||depth<1||depth>6||!Number.isInteger(expansions)||expansions<1||expansions>10000||!Number.isInteger(deadline)||deadline<1||deadline>2000} onClick={()=>void run()}>{busy?'Simulating…':'Simulate removal'}</button>
    {busy&&<button onClick={()=>{active.current?.abort();setBusy(false);setError('Simulation cancelled.');}}>Cancel simulation</button>}
    {error&&<p role="alert">{error}</p>}
    {result&&<div aria-live="polite"><p>{result.status==='complete'?'Complete simulation':'Partial simulation — '+result.truncation_reason}</p><p>Original inventory unchanged · not an authorization decision.</p><p>Before: {result.before.reachable_targets.length} observed reachable targets · {result.before.status}</p><p>After: {result.after.reachable_targets.length} observed reachable targets · {result.after.status}</p><p>Projected edge hash: <code>{result.projected_edge_set_hash}</code></p>{result.changed_targets_known?<><p>Lost reachable targets: {result.lost_reachable_targets.length}</p>{result.lost_reachable_targets.slice(page*20,(page+1)*20).map(id=><p key={id}><code>{id}</code></p>)}<button disabled={page===0} onClick={()=>setPage(page-1)}>Previous lost targets</button><button disabled={(page+1)*20>=result.lost_reachable_targets.length} onClick={()=>setPage(page+1)}>Next lost targets</button></>:<p>Changed targets unknown: incomplete search cannot prove loss of reachability.</p>}</div>}
  </section>;
}
function PathPanel({projection,apiBasePath}:{projection:ProjectionSummary;apiBasePath:string}){
  const [source,setSource]=useState('');
  const [target,setTarget]=useState('');
  const [depth,setDepth]=useState(6);
  const [limit,setLimit]=useState(100);
  const [expanded,setExpanded]=useState(10000);
  const [deadline,setDeadline]=useState(2000);
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<PathQueryResult|null>(null);
  const [error,setError]=useState('');
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>{active.current?.abort();},[]);
  async function run(){
    active.current?.abort();const controller=new AbortController();active.current=controller;
    setBusy(true);setResult(null);setError('');
    try{const value=await queryPaths(apiBasePath,projection,source.trim(),target.trim(),depth,limit,controller.signal,expanded,deadline);if(!controller.signal.aborted)setResult(value);}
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
    {result&&<div aria-live="polite"><p>{result.status==='partial'?'Partial result — '+result.truncation_reason:'Complete bounded search'} · {result.paths.length} potential paths</p><p>{result.expanded_vertices} expansions · {result.examined_edges} examined edges</p>{result.cycle_report_truncated&&<p>Cycle evidence sample capped at 256 records.</p>}
    <p>Ranking model: {result.ranking.weight_version} · heuristic priority, not probability of compromise.</p>
    {result.ranking.status==='unavailable'&&<p>Risk ranking unavailable — {result.ranking.reason}. Showing unranked paths.</p>}
    {result.ranking.coverage==='partial_returned_paths'&&<p>Ranking covers returned paths only, not the global highest-risk paths.</p>}
    {(result.ranking.status==='complete'?result.ranking.entries.map(entry=>({index:entry.path_index,entry})):result.paths.map((_,index)=>({index,entry:null}))).map(({index,entry})=>{const path=result.paths[index];return <article key={index}><p>{path.entity_ids.join(' → ')}</p><p>Permission: {path.permission} · Confidence: {path.confidence}</p><p>Assertions: {path.relationship_ids.join(' · ')}</p><p>Source records: {path.provenance_record_refs.join(' · ')}</p>{entry&&<div><strong>Rank {entry.rank} · Risk priority {entry.score.points}/100</strong><p>Adjusted confidence: {(entry.score.confidence_bps/100).toFixed(2)}%</p><details><summary>Score explanation</summary>{entry.score.factors.map(f=><p key={f.code}>{f.code}: {f.points}/{f.max_points} — {f.explanation}</p>)}{entry.score.missing_facts.map(f=><p key={f.code}>{f.code}: −{f.confidence_penalty_bps/100} percentage points of evidence coverage — {f.explanation}</p>)}</details></div>}</article>})}</div>}
  </section>;
}
type ValidationResponse = {
  status: 'accepted' | 'rejected';
  result: { snapshot_id: string; entity_count: number; relationship_count: number; normalized_edge_hash?: string; provenance_inspection?: Inspection; persisted: false; graph_projection_created: false } | null;
  errors: Array<{ code: string; path: string; message: string; retryable: boolean }>;
};
function route(): Route { return location.hash === '#roadmap' ? 'roadmap' : 'workspace'; }

function App({ config }: { config: Runtime }) {
  const [page, setPage] = useState<Route>(route);
  const [query, setQuery] = useState('');
  const [stage, setStage] = useState('all');
  const [preview, setPreview] = useState<{ name: string; bytes: number; fields: string[]; text: string } | null>(null);
  const [validation, setValidation] = useState<ValidationResponse | null>(null);
  const [validationBusy, setValidationBusy] = useState(false);
  const [commitResult, setCommitResult] = useState<SnapshotCommitResponse | null>(null);
  const [projection, setProjection] = useState<ProjectionSummary | null>(null);
  const [projectionBusy, setProjectionBusy] = useState(false);
  const [commitBusy, setCommitBusy] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const generation = useRef(0);
  const operationId = useRef<string | null>(null);
  const [engine, setEngine] = useState<EngineState>({ state: 'checking' });
  const [unlocked,setUnlocked]=useState(false);
  const [attempts,setAttempts]=useState<ImportAttempt[]>([]);
  function noteAttempt(stage:ImportAttempt['stage'],status:ImportAttempt['status'],reason:string){setAttempts(previous=>[{id:crypto.randomUUID(),time:new Date().toISOString(),stage,status,reason},...previous].slice(0,20));}
  const [authBusy,setAuthBusy]=useState(false);
  const [authError,setAuthError]=useState('');
  const credential=useRef<HTMLInputElement>(null);
  const privateMode=engine.meta?.privateProfile===true;
  const engineAllowed=engine.state==='ready'&&(!privateMode||unlocked);
  async function unlock(){
    const token=credential.current?.value??'';if(credential.current)credential.current.value='';setAuthBusy(true);setAuthError('');
    try{await authenticateOwner(token.trim());setUnlocked(true);}catch(reason){setAuthError(reason instanceof Error?reason.message:'Authentication failed.');}finally{setAuthBusy(false);}
  }
  function lock(){setAttempts([]);clearOwnerToken();setUnlocked(false);generation.current++;operationId.current=null;setPreview(null);setValidation(null);setCommitResult(null);setProjection(null);setError('');setAuthError('');}
  useEffect(() => {
    const controller = new AbortController();
    setEngine({ state: 'checking' });
    fetchEngineMeta(config.apiBasePath, controller.signal)
      .then(meta => setEngine({ state: 'ready', meta }))
      .catch(() => { if (!controller.signal.aborted) setEngine({ state: 'unavailable' }); });
    return () => controller.abort();
  }, [config.apiBasePath]);
  useEffect(() => {
    const onRoute = () => { setPage(route()); document.getElementById('content')?.focus(); };
    addEventListener('hashchange', onRoute);
    return () => removeEventListener('hashchange', onRoute);
  }, []);
  async function importFile(file: File | undefined) {
    if (!file || busy.current || validationBusy || commitBusy || projectionBusy) return;
    const current = ++generation.current;
    setError(''); setPreview(null); setValidation(null); setCommitResult(null); setProjection(null); operationId.current = null;
    if (file.size > config.maxPreviewBytes) { setError('File exceeds the preview limit.'); noteAttempt('preview','rejected','File exceeds the preview limit.'); return; }
    busy.current = true;
    try {
      const source = await file.text();
      const result = inspectJson(source, config.maxPreviewBytes);
      if (current === generation.current) {
        operationId.current = 'ui-' + crypto.randomUUID();
        setPreview({ name: file.name, fields: result.fields, bytes: result.bytes, text: source });
      }
    } catch (reason) {
      if (current === generation.current){setError(reason instanceof Error ? reason.message : 'Unable to read this file.');noteAttempt('preview','rejected','Invalid JSON or unreadable file.');}
    } finally { busy.current = false; }
  }
  async function validateSnapshot() {
    if (!preview || !engineAllowed) return;
    setError('');
    setValidation(null);
    setCommitResult(null); setProjection(null);
    setValidationBusy(true);
    try {
      const snapshot: unknown = JSON.parse(preview.text);
      if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) {
        throw new Error('The selected JSON document must be an inventory snapshot object.');
      }
      const request = {
        schema_version: 1,
        api_version: 'v1',
        request_id: 'ui-' + crypto.randomUUID(),
        operation: 'validate_inventory_snapshot',
      };
      const response = await ownerFetch(config.apiBasePath + '/engine/v1/contracts/validate', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: serializeInventoryRequest(request, preview.text),
      });
      const payload: unknown = await response.json();
      if (typeof payload !== 'object' || payload === null || !('status' in payload)
        || !('errors' in payload) || !Array.isArray(payload.errors)
        || (payload.status !== 'accepted' && payload.status !== 'rejected')) {
        throw new Error('The local engine returned an unsupported validation response (HTTP ' + response.status + ').');
      }
      setValidation(payload as ValidationResponse);
      if(payload.status==='rejected')noteAttempt('validation','rejected',payload.errors.map((issue:unknown)=>typeof issue==='object'&&issue!==null&&'code' in issue?String(issue.code):'VALIDATION_REJECTED').join(' · ').slice(0,1000));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Local validation failed.');noteAttempt('validation','unconfirmed','Validation did not return an accepted result.');
    } finally {
      setValidationBusy(false);
    }
  }

  async function saveSnapshot() {
    if (!preview || validation?.status !== 'accepted' || !engineAllowed) return;
    setError('');
    setCommitBusy(true);
    try {
      const snapshot: unknown = JSON.parse(preview.text);
      const requestId = operationId.current ?? ('ui-' + crypto.randomUUID());
      operationId.current = requestId;
      const result = await commitSnapshot(config.apiBasePath, {
        schema_version: 1,
        api_version: 'v1',
        request_id: requestId,
        snapshot,
      }, undefined, preview.text);
      setCommitResult(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Local snapshot commit failed. Retry using the same operation ID.');noteAttempt('commit','unconfirmed','Save not acknowledged. Retry the same operation ID; inspect durable history.');
    } finally {
      setCommitBusy(false);
    }
  }
  async function projectSavedSnapshot(previous?: ProjectionSummary) {
    if (!commitResult || projectionBusy) return;
    setError(''); setProjection(null); setProjectionBusy(true);
    const current=generation.current;
    try { const value=await buildProjection(config.apiBasePath,commitResult.result,undefined,previous); if(current===generation.current)setProjection(value); }
    catch(reason){if(current===generation.current)setError(reason instanceof Error ? reason.message : 'Projection build failed.');}
    finally{setProjectionBusy(false);}
  }
  const tasks = project.tasks.filter(task => (stage === 'all' || task.stage === stage) && `${task.id} ${task.title}`.toLowerCase().includes(query.toLowerCase()));
  return <div className="app" style={{ '--accent': project.accent } as React.CSSProperties}>
    <a className="skip" href="#content">Skip to content</a>
    <header><a className="brand" href="#workspace"><span className="mark" aria-hidden="true">{project.name.slice(0, 1)}</span>{project.name}</a><nav aria-label="Main"><a href="#workspace" aria-current={page === 'workspace' ? 'page' : undefined}>Workspace</a><a href="#roadmap" aria-current={page === 'roadmap' ? 'page' : undefined}>Roadmap</a></nav><span className="badge">Foundation · 0.0.1</span></header>
    <main id="content" tabIndex={-1}>
      <div className="eyebrow">{project.mode.replaceAll('-', ' ')} · browser workspace</div>
      <h1>{page === 'workspace' ? project.title : 'A clear path to release.'}</h1>
      <p className="intro">{page === 'workspace' ? project.description : 'Track the product plan separately from the web foundation. Each task includes an acceptance target.'}</p>
      {page === 'workspace' ? <>
        <section className="notice" aria-label="Availability"><span className="dot"/>The workspace is available.</section>
        <section className="notice" aria-label="Engine status"><span className="dot"/>{engine.state === 'ready' && engine.meta ? `Engine ready · v${engine.meta.version} · health, validation and durable local snapshot storage; bounded adjacency projection is available after saving; bounded potential path analysis and hypothetical simulation are available.` : engine.state === 'checking' ? 'Checking the local engine…' : engine.state === 'unavailable' ? 'The local engine is unavailable. Restart the workspace with npm start.' : 'The local engine is unavailable in this web-only serving mode.'}</section>
        {privateMode?<section aria-label="Local owner authentication" className="panel"><h2>Local-private workspace</h2>{unlocked?<><p>Owner credential accepted for this tab. The engine checks every protected request.</p><button disabled={validationBusy||commitBusy||projectionBusy} onClick={lock}>Lock workspace</button></>:<><label>Local owner credential <input ref={credential} type="password" autoComplete="off" maxLength={64} disabled={authBusy}/></label><button disabled={authBusy} onClick={()=>void unlock()}>Unlock workspace</button></>}{authError&&<p role="alert">{authError}</p>}</section>:<p className="muted">Local-demo profile: synthetic data only. Do not import private inventory in this unauthenticated demo.</p>}
        <div className="grid"><section className="panel"><div className="eyebrow">Local file preview</div><h2>Inspect a document</h2><p>Choose a JSON inventory snapshot to inspect its top-level fields. It stays in this tab until you explicitly validate or save it through the local loopback engine; no remote service receives it.</p><label className="file-button">Choose JSON file<input aria-label="Choose JSON file" type="file" disabled={validationBusy || commitBusy || projectionBusy || (privateMode&&!unlocked)} accept=".json,application/json" onChange={event => { void importFile(event.target.files?.[0]); event.target.value = ''; }}/></label><p className="muted">Maximum {Math.round(config.maxPreviewBytes / 1024)} KiB · local validation and explicit local save</p>
          {error && <p role="alert" className="error">{error}</p>}
          {preview && <div className="preview" role="status"><h3>{preview.name}</h3><p>{preview.bytes} bytes · {preview.fields.length} top-level fields</p><ul>{preview.fields.slice(0, 30).map(field => <li key={field}><code>{field}</code></li>)}</ul><button onClick={() => void validateSnapshot()} disabled={!engineAllowed || validationBusy || commitBusy || projectionBusy}>{validationBusy ? 'Validating…' : 'Validate snapshot with local engine'}</button><p className="muted">Validation alone does not persist. Use the separate save action to commit this snapshot locally; no graph is created.</p>{validation && <div className="validation-result" aria-live="polite"><strong>{validation.status === 'accepted' ? 'Snapshot valid' : 'Snapshot rejected'}</strong>{validation.result && <p>{validation.result.entity_count} entities · {validation.result.relationship_count} relationships · not persisted yet</p>}{validation.result?.normalized_edge_hash && <p>Normalized edge hash: <code>{validation.result.normalized_edge_hash}</code></p>}{validation.result?.provenance_inspection && <ProvenancePanel key={validation.result.normalized_edge_hash} inspection={validation.result.provenance_inspection}/>}{validation.errors.map((issue, index) => <p className="validation-issue" key={issue.code + issue.path + index}><code>{issue.code}</code> {issue.path && <span>at {issue.path}: </span>}{issue.message}</p>)}</div>}{validation?.status === 'accepted' && <button onClick={() => void saveSnapshot()} disabled={commitBusy || validationBusy || Boolean(commitResult) || !engineAllowed}>{commitBusy ? 'Saving locally…' : 'Save validated snapshot locally'}</button>}{commitResult && <div className="validation-result" aria-live="polite"><strong>Snapshot saved locally</strong><p>Revision {commitResult.result.revision} · {commitResult.result.bytes} bytes · {commitResult.status === 'replayed' ? 'idempotent replay' : commitResult.result.created ? 'new snapshot' : 'existing snapshot, new operation'}</p><p><code>{commitResult.result.snapshot_sha256}</code></p><p className="muted">Persisted locally. Save does not create a graph projection.</p><ConflictPanel key={commitResult.result.snapshot_sha256} commit={commitResult.result} apiBasePath={config.apiBasePath}/><DiffPanel key={commitResult.result.snapshot_id} commit={commitResult.result} apiBasePath={config.apiBasePath}/><button onClick={() => void projectSavedSnapshot()} disabled={projectionBusy}>{projectionBusy ? 'Building…' : 'Build graph projection'}</button>{projection && <section aria-label="Graph projection" style={{overflowWrap:'anywhere'}}><h3>Graph projection built</h3><p>Snapshot revision {projection.snapshot_revision} · {projection.vertex_count} vertices · {projection.edge_count} edges</p><p>Projection budget: {projection.projection_bytes} / {projection.memory_budget_bytes} bytes · Max out-degree {projection.max_out_degree}</p><p>Edge hash: <code>{projection.edge_set_hash}</code></p><p>Derived, non-authoritative; not an authorization decision.</p><button disabled={projectionBusy} onClick={() => void projectSavedSnapshot(projection)}>Discard and rebuild projection</button><p className="muted">Rebuild reloads saved inventory and compares its semantic hash. The local rebuild ticket expires after 60 seconds; build a fresh projection if needed.</p><PathPanel key={projection.snapshot_sha256} projection={projection} apiBasePath={config.apiBasePath}/><SimulationPanel key={projection.edge_set_hash} projection={projection} apiBasePath={config.apiBasePath}/></section>}</div>}<button className="secondary-button" disabled={validationBusy || commitBusy || projectionBusy} onClick={() => { generation.current++; operationId.current = null; setPreview(null); setValidation(null); setCommitResult(null); setProjection(null); }}>Clear preview</button></div>}
        </section><section className="panel"><div className="eyebrow">Product contract</div><h2>{project.documentType.replaceAll('-', ' ')}</h2><p>The engine will enforce these domain guarantees.</p><ul className="invariants">{project.invariants.map(invariant => <li key={invariant}>{invariant}</li>)}</ul><a className="text-link" href="#roadmap">Explore the implementation plan <span aria-hidden="true">→</span></a></section></div>
        {engineAllowed&&<Inventory apiBasePath={config.apiBasePath} attempts={attempts} latestTenant={commitResult?.result.tenant_id} enabled={engineAllowed}/>}
        <section className="panel"><div className="eyebrow">Web foundation</div><h2>Release preparation</h2><div className="milestones">{project.webTasks.map(task => <article key={task.id}><span className="task-id">{task.id}</span><h3>{task.title}</h3><span className={'state ' + task.status}>{task.status.replaceAll('_', ' ')}</span></article>)}</div></section>
      </> : <section className="panel"><div className="filters"><label>Search tasks<input value={query} onChange={event => setQuery(event.target.value)} placeholder="ID or task title" type="search"/></label><label>Stage<select value={stage} onChange={event => setStage(event.target.value)}><option value="all">All stages</option>{[...new Set(project.tasks.map(task => task.stage))].map(value => <option key={value} value={value}>{value}</option>)}</select></label></div><p aria-live="polite" className="muted">{tasks.length} of {project.tasks.length} product tasks</p><ol className="tasks">{tasks.map(task => <li key={task.id}><div className="task-line"><span className="task-id">{task.id}</span><h2>{task.title}</h2><span className="state">{task.status.replaceAll('_', ' ')}</span></div><p>{task.acceptance.join(' ')}</p><p className="muted">Stage: {task.stage} · Prerequisites: {task.dependsOn.join(', ') || 'None'}</p></li>)}</ol>{tasks.length === 0 && <p>No matching tasks.</p>}</section>}
    </main><footer><span>{project.name}</span><span>No telemetry · No automatic file uploads</span></footer>
  </div>;
}

const root = createRoot(document.getElementById('root')!);
fetch('/runtime-config.json', { cache: 'no-store', credentials: 'omit' }).then(async response => {
  if (!response.ok) throw new Error('Workspace configuration is unavailable.');
  return validateRuntimeConfig(await response.json(), project.slug) as Runtime;
}).then(config => root.render(<StrictMode><App config={config}/></StrictMode>)).catch(() => {
  root.render(<main className="startup-error"><h1>Workspace unavailable</h1><p>The workspace configuration could not be loaded. Reload the page or contact the operator.</p></main>);
});
