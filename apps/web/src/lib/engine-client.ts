export type EngineMeta = {
  schemaVersion: 1;
  apiVersion: 'v1';
  service: 'privattice-engine';
  status: 'ready';
  version: string;
  capabilities: ['health', 'contract-validation', 'snapshot-storage'];
  storageReady: true;
  domainReady: false;
  privateProfile?: true;
};

export type SnapshotCommitRequest = {
  schema_version: 1;
  api_version: 'v1';
  request_id: string;
  snapshot: unknown;
};

export type SnapshotCommitResponse = {
  schema_version: 1;
  api_version: 'v1';
  request_id: string;
  status: 'committed' | 'replayed';
  result: {
    operation_id: string;
    tenant_id: string;
    snapshot_id: string;
    revision: number;
    snapshot_sha256: string;
    bytes: number;
    committed_at: string;
    persisted: true;
    graph_projection_created: false;
    replayed: boolean;
    created: boolean;
  };
  errors: [];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseEngineMeta(value: unknown): EngineMeta {
  if (!isRecord(value)
    || value.schemaVersion !== 1
    || value.apiVersion !== 'v1'
    || value.service !== 'privattice-engine'
    || value.status !== 'ready'
    || typeof value.version !== 'string'
    || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(value.version)
    || !Array.isArray(value.capabilities)
    || value.capabilities.length !== 3
    || value.capabilities[0] !== 'health'
    || value.capabilities[1] !== 'contract-validation'
    || value.capabilities[2] !== 'snapshot-storage'
    || value.storageReady !== true
    || value.domainReady !== false
    || (value.privateProfile!==undefined && value.privateProfile!==true)) {
    throw new Error('The local engine returned an unsupported engine contract.');
  }
  return value as EngineMeta;
}

export function parseSnapshotCommitResponse(value: unknown): SnapshotCommitResponse {
  if (!isRecord(value) || value.schema_version !== 1 || value.api_version !== 'v1'
    || typeof value.request_id !== 'string'
    || (value.status !== 'committed' && value.status !== 'replayed')
    || !isRecord(value.result)
    || typeof value.result.operation_id !== 'string'
    || typeof value.result.tenant_id !== 'string'
    || typeof value.result.snapshot_id !== 'string'
    || !Number.isSafeInteger(value.result.revision) || Number(value.result.revision) < 1
    || value.result.operation_id !== value.request_id
    || ((value.status === 'replayed') !== (value.result.replayed === true))
    || typeof value.result.snapshot_sha256 !== 'string'
    || !/^sha256:[a-f0-9]{64}$/.test(value.result.snapshot_sha256)
    || !Number.isSafeInteger(value.result.bytes) || Number(value.result.bytes) < 1
    || typeof value.result.committed_at !== 'string'
    || value.result.persisted !== true
    || value.result.graph_projection_created !== false
    || typeof value.result.replayed !== 'boolean'
    || typeof value.result.created !== 'boolean'
    || !Array.isArray(value.errors) || value.errors.length !== 0) {
    throw new Error('The local engine returned an unsupported storage commit contract.');
  }
  return value as SnapshotCommitResponse;
}

export async function fetchEngineMeta(apiBasePath: string, signal?: AbortSignal): Promise<EngineMeta> {
  if (apiBasePath !== '/api') throw new Error('Only the same-origin engine API is supported.');
  const response = await ownerFetch(apiBasePath + '/engine/v1/meta', {
    method: 'GET',
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    headers: { accept: 'application/json' },
    signal,
  });
  if (!response.ok) throw new Error('The local engine is unavailable.');
  return parseEngineMeta(await response.json());
}

// Preserve the uploaded JSON bytes (including duplicate keys) for engine validation.
export function serializeInventoryRequest(header: Record<string, unknown>, source: string): string {
  const value: unknown = JSON.parse(source);
  if (!isRecord(value) || Object.hasOwn(header, 'snapshot')) throw new Error('Expected one inventory JSON object.');
  return JSON.stringify(header).slice(0, -1) + ',"snapshot":' + source + '}';
}

export async function commitSnapshot(
  apiBasePath: string,
  request: SnapshotCommitRequest,
  signal?: AbortSignal,
  rawSnapshot?: string,
): Promise<SnapshotCommitResponse> {
  if (apiBasePath !== '/api') throw new Error('Only the same-origin engine API is supported.');
  const response = await ownerFetch(apiBasePath + '/engine/v1/snapshots', {
    method: 'POST',
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: rawSnapshot === undefined ? JSON.stringify(request) : serializeInventoryRequest({
      schema_version: request.schema_version, api_version: request.api_version, request_id: request.request_id,
    }, rawSnapshot),
    signal,
  });
  const payload: unknown = await response.json();
  if (response.status !== 200) {
    const issues = isRecord(payload) && Array.isArray(payload.errors)
      ? payload.errors.filter(isRecord).map(issue => String(issue.code ?? 'STORAGE_ERROR') + ': ' + String(issue.message ?? 'Snapshot commit failed.'))
      : [];
    throw new Error(issues.join(' · ') || 'Local snapshot commit failed (HTTP ' + response.status + ').');
  }
  return parseSnapshotCommitResponse(payload);
}

export type ProjectionSummary = {
  schema_version: 1; tenant_id: string; snapshot_id: string; snapshot_revision: number; snapshot_sha256: string;
  edge_set_hash: string; vertex_count: number; edge_count: number; max_out_degree: number;
  projection_bytes: number; memory_budget_bytes: number; authoritative: false; authorization_decision: false; rebuild_ticket: string;
};
export async function buildProjection(apiBasePath: string, commit: SnapshotCommitResponse['result'], signal?: AbortSignal, previous?: ProjectionSummary): Promise<ProjectionSummary> {
  if (apiBasePath !== '/api') throw new Error('Only the same-origin engine API is supported.');
  const response = await ownerFetch(apiBasePath + (previous ? '/engine/v1/graph/rebuild' : '/engine/v1/graph/projection'), {
    method:'POST', cache:'no-store', credentials:'omit', redirect:'error', signal,
    headers:{accept:'application/json','content-type':'application/json'},
    body:JSON.stringify({schema_version:1,tenant_id:commit.tenant_id,snapshot_id:commit.snapshot_id,snapshot_sha256:commit.snapshot_sha256,...(previous ? {edge_set_hash:previous.edge_set_hash,rebuild_ticket:previous.rebuild_ticket} : {})}),
  });
  const payload: unknown = await response.json();
  if (!response.ok) throw new Error(isRecord(payload) && typeof payload.error==='string' ? payload.error : 'Projection build failed.');
  if (!isRecord(payload) || payload.schema_version!==1 || payload.status!=='complete' || !isRecord(payload.result)) throw new Error('Unsupported projection response.');
  const v=payload.result;
  const bounded=(x:unknown,min:number,max:number)=>typeof x==='number' && Number.isSafeInteger(x) && x>=min && x<=max;
  if (v.schema_version!==1 || v.tenant_id!==commit.tenant_id || v.snapshot_id!==commit.snapshot_id || v.snapshot_sha256!==commit.snapshot_sha256 ||
      !bounded(v.snapshot_revision,1,commit.revision) || typeof v.edge_set_hash!=='string' || !/^sha256:[a-f0-9]{64}$/.test(v.edge_set_hash) ||
      !bounded(v.vertex_count,1,10000) || !bounded(v.edge_count,0,50000) || !bounded(v.max_out_degree,0,4096) ||
      !bounded(v.memory_budget_bytes,1,8*1024*1024) || !bounded(v.projection_bytes,1,Number(v.memory_budget_bytes)) ||
      v.authoritative!==false || v.authorization_decision!==false) throw new Error('Invalid projection receipt.');
  if (typeof payload.rebuild_ticket!=='string' || !/^[a-f0-9]{64}$/.test(payload.rebuild_ticket) || (previous && (v.edge_set_hash!==previous.edge_set_hash || v.snapshot_revision!==previous.snapshot_revision))) throw new Error('Invalid rebuild receipt.');
  return {...v,rebuild_ticket:payload.rebuild_ticket} as ProjectionSummary;
}

export type PotentialPath = {entity_ids:string[];relationship_ids:string[];permission:string;confidence:number;provenance_record_refs:string[]};
export type RiskFactor = {code:string;points:number;max_points:number;observed:boolean;explanation:string};
export type MissingRiskFact = {code:string;confidence_penalty_bps:number;explanation:string};
export type RiskScore = {weight_version:'privattice-risk-v1';points:number;max_points:100;evidence_confidence_bps:number;confidence_bps:number;factors:RiskFactor[];missing_facts:MissingRiskFact[]};
export type RiskRanking = {weight_version:'privattice-risk-v1';status:'complete'|'unavailable';coverage:'returned_paths'|'partial_returned_paths'|'none';reason?:string;authorization_decision:false;entries:{path_index:number;rank:number;score:RiskScore}[]};
export type PathQueryResult = {status:'complete'|'partial';claim:'potential_access_path';authoritative_access_decision:false;truncated:boolean;truncation_reason?:string;paths:PotentialPath[];expanded_vertices:number;examined_edges:number;cycle_report_truncated:boolean;cycle_edges_ignored_for_revisit:string[];ranking:RiskRanking};
export async function queryPaths(apiBasePath:string,projection:ProjectionSummary,source:string,target:string,maxDepth:number,maxPaths:number,signal?:AbortSignal,maxExpanded=10000,deadlineMS=2000):Promise<PathQueryResult>{
  if(apiBasePath!=='/api')throw new Error('Only the same-origin engine API is supported.');
  const response=await ownerFetch(apiBasePath+'/engine/v1/graph/paths',{method:'POST',cache:'no-store',credentials:'omit',redirect:'error',signal,headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify({schema_version:1,tenant_id:projection.tenant_id,snapshot_id:projection.snapshot_id,snapshot_sha256:projection.snapshot_sha256,edge_set_hash:projection.edge_set_hash,query:{source_entity_id:source,target_entity_id:target,max_depth:maxDepth,max_paths:maxPaths,max_expanded_vertices:maxExpanded,deadline_ms:deadlineMS}})});
  const payload:unknown=await response.json();
  if(!response.ok)throw new Error(isRecord(payload)&&typeof payload.error==='string'?payload.error:'Path query failed.');
  if(!isRecord(payload)||payload.schema_version!==1||!isRecord(payload.result))throw new Error('Unsupported path result.');
  return parsePathResult(payload,projection,source,target,maxDepth,maxPaths,maxExpanded);
}
function parsePathResult(payload:unknown,projection:ProjectionSummary,source:string,target:string,maxDepth:number,maxPaths:number,maxExpanded:number):PathQueryResult{
  if(!isRecord(payload)||payload.schema_version!==1||!isRecord(payload.result))throw new Error('Unsupported path result.');
  const v=payload.result;
  const strings=(x:unknown,n:number)=>Array.isArray(x)&&x.length===n&&x.every(s=>typeof s==='string'&&s.length>0);
  if(v.schema_version!==1||v.snapshot_id!==projection.snapshot_id||v.tenant_id!==projection.tenant_id||v.snapshot_revision!==projection.snapshot_revision||v.snapshot_sha256!==projection.snapshot_sha256||v.edge_set_hash!==projection.edge_set_hash||
    (v.status!=='complete'&&v.status!=='partial')||v.status!==payload.status||v.claim!=='potential_access_path'||v.authoritative_access_decision!==false||
    v.truncated!==(v.status==='partial')||(v.truncated&&typeof v.truncation_reason!=='string')||!Array.isArray(v.paths)||v.paths.length>maxPaths||
    typeof v.expanded_vertices!=='number'||!Number.isSafeInteger(v.expanded_vertices)||v.expanded_vertices<0||v.expanded_vertices>maxExpanded||typeof v.cycle_report_truncated!=='boolean'||!Array.isArray(v.cycle_edges_ignored_for_revisit)||v.cycle_edges_ignored_for_revisit.length>256||!v.cycle_edges_ignored_for_revisit.every(x=>typeof x==='string'&&x.length>0)||
    typeof v.examined_edges!=='number'||!Number.isSafeInteger(v.examined_edges)||v.examined_edges<0||v.examined_edges>50000||
    !v.paths.every(x=>isRecord(x)&&Array.isArray(x.relationship_ids)&&x.relationship_ids.length>=1&&x.relationship_ids.length<=maxDepth&&strings(x.relationship_ids,x.relationship_ids.length)&&strings(x.entity_ids,x.relationship_ids.length+1)&&Array.isArray(x.entity_ids)&&x.entity_ids[0]===source&&x.entity_ids[x.entity_ids.length-1]===target&&strings(x.provenance_record_refs,x.relationship_ids.length)&&typeof x.permission==='string'&&typeof x.confidence==='number'&&Number.isFinite(x.confidence)&&x.confidence>=0&&x.confidence<=1))throw new Error('Invalid path result.');
  const ranking=v.ranking;
  const integer=(x:unknown,min:number,max:number)=>typeof x==='number'&&Number.isInteger(x)&&x>=min&&x<=max;
  if(!isRecord(ranking)||ranking.weight_version!=='privattice-risk-v1'||ranking.authorization_decision!==false||!Array.isArray(ranking.entries))throw new Error('Invalid ranking contract.');
  if(ranking.status==='unavailable'){
    if(ranking.coverage!=='none'||ranking.entries.length!==0||!['CANCELLED','DEADLINE_EXCEEDED'].includes(String(ranking.reason)))throw new Error('Invalid unavailable ranking.');
  }else{
    if(ranking.status!=='complete'||ranking.coverage!==(v.truncated?'partial_returned_paths':'returned_paths')||ranking.entries.length!==v.paths.length)throw new Error('Invalid ranking coverage.');
    const indices=new Set<number>();
    for(const [i,entry] of ranking.entries.entries()){
      if(!isRecord(entry)||!integer(entry.path_index,0,v.paths.length-1)||entry.rank!==i+1||indices.has(Number(entry.path_index))||!isRecord(entry.score))throw new Error('Invalid ranking entry.');
      indices.add(Number(entry.path_index));const s=entry.score;
      if(s.weight_version!==ranking.weight_version||s.max_points!==100||!integer(s.points,0,100)||!integer(s.evidence_confidence_bps,0,10000)||!integer(s.confidence_bps,0,Number(s.evidence_confidence_bps))||!Array.isArray(s.factors)||s.factors.length!==2||!Array.isArray(s.missing_facts)||s.missing_facts.length<2||s.missing_facts.length>3)throw new Error('Invalid score.');
      let sum=0,penalty=0;
      for(const f of s.factors){if(!isRecord(f)||typeof f.code!=='string'||!integer(f.max_points,1,100)||!integer(f.points,0,Number(f.max_points))||typeof f.observed!=='boolean'||typeof f.explanation!=='string')throw new Error('Invalid risk factor.');sum+=Number(f.points);}
      for(const fact of s.missing_facts){if(!isRecord(fact)||typeof fact.code!=='string'||!integer(fact.confidence_penalty_bps,1,10000)||typeof fact.explanation!=='string')throw new Error('Invalid missing fact.');penalty+=Number(fact.confidence_penalty_bps);}
      if(sum!==s.points||penalty>10000||Math.floor(Number(s.evidence_confidence_bps)*(10000-penalty)/10000)!==s.confidence_bps)throw new Error('Invalid score arithmetic.');
    }
  }
  return v as PathQueryResult;
}

export type ResolutionReference = {snapshot_id:string;snapshot_sha256:string};
export type ResolutionAssertion = {id:string;kind:'grants';from:string;to:string;tenant_id:string;effect:'allow'|'deny';permission:string;provenance:{source_id:string;record_ref:string;observed_at:string};confidence:{score:number;label:string;basis:string}};
export type ResolutionEvidence = {snapshot_id:string;snapshot_sha256:string;snapshot_revision:number;priority:number;assertion:ResolutionAssertion};
export type ConflictResolution = {status:'preferred'|'unresolved'|'consistent';policy_version:'privattice-source-precedence-v1';reason:string;preferred_effect?:'allow'|'deny';preferred_source?:string;resolution_sha256:string;evidence:ResolutionEvidence[];authorization_decision:false;inventory_mutated:false};
export async function resolveConflict(apiBasePath:string,tenant:string,from:string,to:string,permission:string,precedence:string[],snapshots:ResolutionReference[],signal?:AbortSignal):Promise<ConflictResolution>{
  if(apiBasePath!=='/api')throw new Error('Only the same-origin engine API is supported.');
  const response=await ownerFetch(apiBasePath+'/engine/v1/inventory/resolve',{method:'POST',cache:'no-store',credentials:'omit',redirect:'error',signal,headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify({schema_version:1,tenant_id:tenant,from,to,permission,policy_version:'privattice-source-precedence-v1',source_precedence:precedence,snapshots})});
  const payload:unknown=await response.json();
  if(!response.ok)throw new Error(isRecord(payload)&&typeof payload.error==='string'?payload.error:'Resolution failed.');
  if(!isRecord(payload)||payload.schema_version!==1||payload.status!=='complete'||!isRecord(payload.result))throw new Error('Invalid resolution response.');
  const v=payload.result;
  if(v.schema_version!==1||v.policy_version!=='privattice-source-precedence-v1'||v.tenant_id!==tenant||v.from!==from||v.to!==to||v.permission!==permission||JSON.stringify(v.source_precedence)!==JSON.stringify(precedence)||v.authorization_decision!==false||v.inventory_mutated!==false||typeof v.resolution_sha256!=='string'||!/^sha256:[a-f0-9]{64}$/.test(v.resolution_sha256)||!Array.isArray(v.evidence)||v.evidence.length<1||v.evidence.length>256)throw new Error('Invalid resolution binding.');
  const reason=v.status==='unresolved'?'TOP_SOURCE_CONFLICT':v.status==='preferred'?'EXPLICIT_SOURCE_PRECEDENCE':v.status==='consistent'?'ASSERTIONS_AGREE':null;
  if(!reason||v.reason!==reason)throw new Error('Invalid resolution status.');
  for(const e of v.evidence){
    if(!isRecord(e)||!snapshots.some(s=>s.snapshot_id===e.snapshot_id&&s.snapshot_sha256===e.snapshot_sha256)||typeof e.snapshot_revision!=='number'||!Number.isSafeInteger(e.snapshot_revision)||e.snapshot_revision<1||typeof e.priority!=='number'||!Number.isInteger(e.priority)||e.priority<1||e.priority>precedence.length||!isRecord(e.assertion))throw new Error('Invalid source evidence.');
    const a=e.assertion;
    if(typeof a.id!=='string'||a.kind!=='grants'||a.tenant_id!==tenant||a.from!==from||a.to!==to||a.permission!==permission||(a.effect!=='allow'&&a.effect!=='deny')||!isRecord(a.provenance)||a.provenance.source_id!==precedence[e.priority-1]||typeof a.provenance.record_ref!=='string'||typeof a.provenance.observed_at!=='string'||!isRecord(a.confidence)||typeof a.confidence.score!=='number'||!Number.isFinite(a.confidence.score)||a.confidence.score<0||a.confidence.score>1||typeof a.confidence.label!=='string'||typeof a.confidence.basis!=='string')throw new Error('Invalid assertion evidence.');
  }
  if(v.status==='unresolved'?(v.preferred_effect!==undefined||v.preferred_source!==undefined):((v.preferred_effect!=='allow'&&v.preferred_effect!=='deny')||!precedence.includes(String(v.preferred_source))))throw new Error('Invalid preferred assertion.');
  return v as ConflictResolution;
}

export type Reachability = {status:'complete'|'partial';truncation_reason?:string;reachable_targets:string[];expanded_vertices:number;examined_edges:number};
export type SimulationResult = {schema_version:1;simulation_version:'privattice-edge-removal-v1';status:'complete'|'partial';truncation_reason?:string;claim:'hypothetical_potential_reachability';source_snapshot_digest:string;original_edge_set_hash:string;projected_edge_set_hash:string;source_entity_id:string;removed_relationship_ids:string[];before:Reachability;after:Reachability;changed_targets_known:boolean;lost_reachable_targets:string[];gained_reachable_targets:string[];source_snapshot_unchanged:true;authoritative_access_decision:false};
export async function simulateRemoval(apiBasePath:string,projection:ProjectionSummary,source:string,removed:string[],depth:number,expanded:number,deadline:number,signal?:AbortSignal):Promise<SimulationResult>{
  if(apiBasePath!=='/api')throw new Error('Only the same-origin engine API is supported.');
  const response=await ownerFetch(apiBasePath+'/engine/v1/graph/simulate',{method:'POST',cache:'no-store',credentials:'omit',redirect:'error',signal,headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify({schema_version:1,tenant_id:projection.tenant_id,snapshot_id:projection.snapshot_id,snapshot_sha256:projection.snapshot_sha256,edge_set_hash:projection.edge_set_hash,source_entity_id:source,removed_relationship_ids:removed,max_depth:depth,max_expanded_vertices:expanded,deadline_ms:deadline})});
  const payload:unknown=await response.json();
  if(!response.ok)throw new Error(isRecord(payload)&&typeof payload.error==='string'?payload.error:'Simulation failed.');
  if(!isRecord(payload)||payload.schema_version!==1||!isRecord(payload.result))throw new Error('Invalid simulation response.');
  const v=payload.result;
  const ids=(x:unknown):x is string[]=>Array.isArray(x)&&x.length<=10000&&x.every(s=>typeof s==='string'&&s.length>0)&&new Set(x).size===x.length&&x.every((id,i)=>i===0||x[i-1]<id);
  const reasons=['DEPTH_LIMIT','EXPANSION_LIMIT','EDGE_LIMIT','CANCELLED','DEADLINE_EXCEEDED','PROVENANCE_UNAVAILABLE'];
  const counter=(x:unknown,max:number)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=max;
  const pass=(x:unknown):x is Reachability=>isRecord(x)&&(x.status==='complete'||x.status==='partial')&&(x.status==='complete'?x.truncation_reason===undefined:reasons.includes(String(x.truncation_reason)))&&ids(x.reachable_targets)&&counter(x.expanded_vertices,expanded)&&counter(x.examined_edges,50000);
  if(v.schema_version!==1||v.simulation_version!=='privattice-edge-removal-v1'||v.claim!=='hypothetical_potential_reachability'||v.tenant_id!==projection.tenant_id||v.snapshot_id!==projection.snapshot_id||v.snapshot_revision!==projection.snapshot_revision||v.source_snapshot_digest!==projection.snapshot_sha256||v.original_edge_set_hash!==projection.edge_set_hash||typeof v.projected_edge_set_hash!=='string'||!/^sha256:[a-f0-9]{64}$/.test(v.projected_edge_set_hash)||v.source_entity_id!==source||JSON.stringify(v.removed_relationship_ids)!==JSON.stringify([...removed].sort())||v.source_snapshot_unchanged!==true||v.authoritative_access_decision!==false||!pass(v.before)||!pass(v.after)||!ids(v.lost_reachable_targets)||!ids(v.gained_reachable_targets)||v.gained_reachable_targets.length!==0)throw new Error('Invalid simulation binding.');
  const complete=v.before.status==='complete'&&v.after.status==='complete';
  if(v.status!==(complete?'complete':'partial')||v.status!==payload.status||v.changed_targets_known!==complete)throw new Error('Invalid simulation coverage.');
  if(complete){
    if(v.truncation_reason!==undefined)throw new Error('Invalid complete simulation reason.');
    const before=new Set(v.before.reachable_targets);
    if(v.after.reachable_targets.some(id=>!before.has(id)))throw new Error('Removal cannot add reachable targets.');
    const after=new Set(v.after.reachable_targets);
    if(JSON.stringify(v.lost_reachable_targets)!==JSON.stringify(v.before.reachable_targets.filter(id=>!after.has(id))))throw new Error('Invalid simulation delta.');
  }else if(v.lost_reachable_targets.length!==0||!reasons.includes(String(v.truncation_reason))||v.truncation_reason!==(v.before.truncation_reason??v.after.truncation_reason))throw new Error('Incomplete simulation claims a delta.');
  return v as SimulationResult;
}

export type SemanticEdge = {kind:'member_of'|'grants';from:string;to:string;effect:'membership'|'allow'|'deny';permission:string};
export type DiffEvidence = {count:number;sha256:string};
export type EdgeDelta = {edge:SemanticEdge;before:DiffEvidence|null;after:DiffEvidence|null};
export type SnapshotDiff = {diff_version:'privattice-semantic-diff-v1';added:EdgeDelta[];removed:EdgeDelta[];evidence_changed:EdgeDelta[];unchanged:number;semantic_changed:boolean;inventory_mutated:false;authorization_decision:false};
export async function compareSnapshots(apiBasePath:string,tenant:string,before:ResolutionReference,after:ResolutionReference,signal?:AbortSignal):Promise<SnapshotDiff>{
 if(apiBasePath!=='/api')throw new Error('Only the same-origin engine API is supported.');
 const response=await ownerFetch(apiBasePath+'/engine/v1/inventory/diff',{method:'POST',cache:'no-store',credentials:'omit',redirect:'error',signal,headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify({schema_version:1,tenant_id:tenant,before,after})});
 const payload:unknown=await response.json();
 if(!response.ok)throw new Error(isRecord(payload)&&typeof payload.error==='string'?payload.error:'Comparison failed.');
 if(!isRecord(payload)||payload.schema_version!==1||payload.status!=='complete'||!isRecord(payload.result))throw new Error('Invalid comparison.');
 const v=payload.result;
 const hash=(x:unknown)=>typeof x==='string'&&/^sha256:[a-f0-9]{64}$/.test(x);
 const count=(x:unknown,min=0)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=min&&x<=50000;
 const bound=(x:unknown,ref:ResolutionReference)=>isRecord(x)&&x.snapshot_id===ref.snapshot_id&&x.snapshot_sha256===ref.snapshot_sha256&&typeof x.revision==='number'&&Number.isSafeInteger(x.revision)&&x.revision>0&&hash(x.edge_set_hash);
 const evidence=(x:unknown)=>isRecord(x)&&count(x.count,1)&&hash(x.sha256);
 if(v.schema_version!==1||v.diff_version!=='privattice-semantic-diff-v1'||v.tenant_id!==tenant||typeof v.source_id!=='string'||!bound(v.before,before)||!bound(v.after,after)||v.inventory_mutated!==false||v.authorization_decision!==false||!count(v.unchanged)||!Array.isArray(v.added)||!Array.isArray(v.removed)||!Array.isArray(v.evidence_changed)||v.added.length+v.removed.length+v.evidence_changed.length>256||v.semantic_changed!==(v.added.length+v.removed.length>0))throw new Error('Invalid comparison binding.');
 const keys=new Set<string>();
 for(const [kind,entries] of [['added',v.added],['removed',v.removed],['evidence_changed',v.evidence_changed]] as const){
  for(const e of entries){
   if(!isRecord(e)||!isRecord(e.edge)||typeof e.edge.from!=='string'||typeof e.edge.to!=='string'||typeof e.edge.permission!=='string'||!(e.edge.kind==='member_of'&&e.edge.effect==='membership'&&e.edge.permission===''||e.edge.kind==='grants'&&(e.edge.effect==='allow'||e.edge.effect==='deny')&&e.edge.permission!==''))throw new Error('Invalid semantic edge.');
   const key=JSON.stringify([e.edge.kind,e.edge.from,e.edge.to,e.edge.effect,e.edge.permission]);if(keys.has(key))throw new Error('Duplicate semantic edge.');keys.add(key);
   if(kind==='added'?e.before!==null||!evidence(e.after):kind==='removed'?e.after!==null||!evidence(e.before):!evidence(e.before)||!evidence(e.after))throw new Error('Invalid evidence digest.');
  }
 }
 return v as SnapshotDiff;
}

let ownerToken='';
export function clearOwnerToken(){ownerToken='';}
export async function ownerFetch(path:string,options:RequestInit={}):Promise<Response>{
 if(!/^\/api\/engine\/v1\/(?:meta|health|auth\/session|contracts\/validate|snapshots|graph\/(?:projection|rebuild|paths|simulate)|inventory\/(?:history|resolve|diff)|export\/(?:analysis|redacted))$/.test(path))throw new Error('Only the same-origin engine API is supported.');
 const headers=new Headers(options.headers);
 const admittedToken=ownerToken;
 if(admittedToken)headers.set('authorization','Bearer '+admittedToken);
 else headers.delete('authorization');
 const invalidate=()=>{if(admittedToken&&ownerToken===admittedToken){clearOwnerToken();globalThis.dispatchEvent(new Event('privattice-owner-invalidated'));}};
 try{
  const response=await fetch(path,{...options,headers,credentials:'omit',cache:'no-store',redirect:'error'});
  if(response.status===401||response.status===503)invalidate();
  if(admittedToken&&ownerToken!==admittedToken)throw new Error('Local owner session no longer active.');
  return response;
 }catch(error){if(!options.signal?.aborted)invalidate();throw error;}
}
export async function authenticateOwner(token:string):Promise<void>{
 if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Enter the 64-character local owner credential.');
 const response=await fetch('/api/engine/v1/auth/session',{method:'GET',cache:'no-store',credentials:'omit',redirect:'error',headers:{accept:'application/json',authorization:'Bearer '+token}});
 const result:unknown=await response.json();
 if(!response.ok||!isRecord(result)||result.schema_version!==1||result.authenticated!==true)throw new Error('Local owner authentication failed or expired.');
 ownerToken=token;
}

export type HistoryEntry={operation_id:string;revision:number;committed_at:string;snapshot_id:string;snapshot_sha256:string;snapshot_revision:number;source_id:string;source_type:string;record_set_id:string;observed_at:string;entity_count:number;relationship_count:number;resource_count:number;grant_count:number;missing_context:string[]};
export type HistoryPage={entries:HistoryEntry[];next_before_revision:number;tenant_id:string};
export async function fetchHistory(apiBasePath:string,tenant:string,before:number,signal?:AbortSignal):Promise<HistoryPage>{
 const response=await ownerFetch(apiBasePath+'/engine/v1/inventory/history',{method:'POST',signal,headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({schema_version:1,tenant_id:tenant,before_revision:before,limit:5})});
 const body:unknown=await response.json();
 if(!response.ok)throw new Error(isRecord(body)&&typeof body.error==='string'?body.error:'Inventory history unavailable.');
 if(!isRecord(body)||body.schema_version!==1||body.status!=='complete'||!isRecord(body.result))throw new Error('Invalid history response.');
 const v=body.result;
 const integer=(x:unknown,min:number,max:number)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=min&&x<=max;
 if(v.schema_version!==1||v.history_version!=='privattice-inventory-history-v1'||v.tenant_id!==tenant||v.failed_attempts_persisted!==false||v.authorization_decision!==false||!integer(v.next_before_revision,0,10000)||!Array.isArray(v.entries)||v.entries.length>5)throw new Error('Invalid history binding.');
 let prior=before||10001;const operations=new Set<string>();
 for(const e of v.entries){
  if(!isRecord(e)||typeof e.operation_id!=='string'||operations.has(e.operation_id)||!integer(e.revision,1,prior-1)||!integer(e.snapshot_revision,1,Number(e.revision))||typeof e.snapshot_id!=='string'||typeof e.snapshot_sha256!=='string'||!/^sha256:[a-f0-9]{64}$/.test(e.snapshot_sha256)||typeof e.source_id!=='string'||typeof e.source_type!=='string'||typeof e.record_set_id!=='string'||typeof e.observed_at!=='string'||!Number.isFinite(Date.parse(e.observed_at))||typeof e.committed_at!=='string'||!Number.isFinite(Date.parse(e.committed_at))||!integer(e.entity_count,0,10000)||!integer(e.relationship_count,0,50000)||!integer(e.resource_count,0,Number(e.entity_count))||!integer(e.grant_count,0,Number(e.relationship_count))||!Array.isArray(e.missing_context)||e.missing_context.length>5||!e.missing_context.every(x=>typeof x==='string'))throw new Error('Invalid history entry.');
  operations.add(e.operation_id);prior=Number(e.revision);
 }
 if(v.next_before_revision!==0&&(v.entries.length!==5||v.next_before_revision!==prior))throw new Error('Invalid history cursor.');
 return v as HistoryPage;
}

export type ReportQuery={source_entity_id:string;target_entity_id:string;max_depth:number;max_paths:number;max_expanded_vertices:number;deadline_ms:number};
export type ReportBundle={schema_version:1;payload_json:string;payload_sha256:string};
export type AnalysisReport={bundle:ReportBundle;analysis:PathQueryResult;entities:{id:string;display_name:string}[]};
export async function exportAnalysis(apiBasePath:string,projection:ProjectionSummary,query:ReportQuery,signal?:AbortSignal):Promise<AnalysisReport>{
 if(apiBasePath!=='/api')throw new Error('Only the same-origin engine API is supported.');
 const response=await ownerFetch(apiBasePath+'/engine/v1/export/analysis',{method:'POST',signal,headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({schema_version:1,tenant_id:projection.tenant_id,snapshot_id:projection.snapshot_id,snapshot_sha256:projection.snapshot_sha256,edge_set_hash:projection.edge_set_hash,query})});
 const raw:unknown=await response.json();
 if(!response.ok)throw new Error(isRecord(raw)&&typeof raw.error==='string'?raw.error:'Report engine unavailable.');
 if(!isRecord(raw)||raw.schema_version!==1||raw.status!=='exported'||!isRecord(raw.result))throw new Error('Invalid report envelope.');
 const b=raw.result;
 if(b.schema_version!==1||typeof b.payload_json!=='string'||b.payload_json.length>4*1024*1024||typeof b.payload_sha256!=='string'||!/^sha256:[a-f0-9]{64}$/.test(b.payload_sha256))throw new Error('Invalid report digest.');
 const bytes=new TextEncoder().encode(b.payload_json);if(bytes.length>4*1024*1024)throw new Error('Report size limit.');
 const digest='sha256:'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
 if(digest!==b.payload_sha256)throw new Error('Report checksum mismatch.');
 const p:unknown=JSON.parse(b.payload_json);
 if(!isRecord(p)||p.schema_version!==1||p.report_version!=='privattice-analysis-report-v1'||p.authoritative_access_decision!==false||p.inventory_mutated!==false||!isRecord(p.query)||!Object.entries(query).every(([k,v])=>isRecord(p.query)&&p.query[k]===v)||!isRecord(p.rules)||p.rules.traversal_version!=='privattice-bounded-simple-path-v1'||p.rules.risk_weight_version!=='privattice-risk-v1'||p.rules.max_examined_edges!==50000||p.rules.claim!=='potential_access_path'||!isRecord(p.analysis)||!Array.isArray(p.entities)||p.entities.length>10000||!Array.isArray(p.assertions)||p.assertions.length>856)throw new Error('Invalid report binding.');
 const analysis=parsePathResult({schema_version:1,status:p.analysis.status,result:p.analysis},projection,query.source_entity_id,query.target_entity_id,query.max_depth,query.max_paths,query.max_expanded_vertices);
 const entities:{id:string;display_name:string}[]=[];const ids=new Set<string>();
 for(const e of p.entities){if(!isRecord(e)||typeof e.id!=='string'||typeof e.display_name!=='string'||e.tenant_id!==projection.tenant_id||ids.has(e.id))throw new Error('Invalid report entities.');ids.add(e.id);entities.push({id:e.id,display_name:e.display_name});}
 const edges=new Map<string,Record<string,unknown>>();
 for(const e of p.assertions){if(!isRecord(e)||typeof e.id!=='string'||e.tenant_id!==projection.tenant_id||typeof e.from!=='string'||typeof e.to!=='string'||!ids.has(e.from)||!ids.has(e.to)||edges.has(e.id)||!isRecord(e.provenance)||typeof e.provenance.record_ref!=='string')throw new Error('Invalid report assertions.');edges.set(e.id,e);}
 for(const path of analysis.paths){for(const [i,id] of path.relationship_ids.entries()){const e=edges.get(id);if(!e||e.from!==path.entity_ids[i]||e.to!==path.entity_ids[i+1]||!isRecord(e.provenance)||e.provenance.record_ref!==path.provenance_record_refs[i])throw new Error('Unbound report evidence.');}}
 if(!ids.has(query.source_entity_id)||!ids.has(query.target_entity_id)||analysis.cycle_edges_ignored_for_revisit.some(id=>!edges.has(id)))throw new Error('Missing report evidence.');
 return {bundle:{schema_version:1,payload_json:b.payload_json,payload_sha256:b.payload_sha256},analysis,entities};
}

export type RedactedPath={entity_ids:string[];relationship_ids:string[];record_refs:string[];permission_category:string;confidence:number};
export type RedactedReport={bundle:ReportBundle;status:'complete'|'partial';reason:string;paths:RedactedPath[]};
export async function exportRedacted(apiBasePath:string,projection:ProjectionSummary,query:ReportQuery,signal?:AbortSignal):Promise<RedactedReport>{
 if(apiBasePath!=='/api')throw new Error('Only the same-origin engine API is supported.');
 const response=await ownerFetch(apiBasePath+'/engine/v1/export/redacted',{method:'POST',signal,headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({schema_version:1,tenant_id:projection.tenant_id,snapshot_id:projection.snapshot_id,snapshot_sha256:projection.snapshot_sha256,edge_set_hash:projection.edge_set_hash,query})});
 const raw:unknown=await response.json();
 if(!response.ok)throw new Error('Redacted report unavailable ('+response.status+').');
 const exact=(value:unknown,keys:string[]):value is Record<string,unknown>=>isRecord(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
 const alias=(value:unknown,namespace:string):value is string=>typeof value==='string'&&new RegExp('^'+namespace+'_[a-f0-9]{64}$').test(value);
 const integer=(value:unknown,min:number,max:number):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max;
 const categories=['read','write','delete','admin','other'];
 if(!exact(raw,['schema_version','status','result'])||raw.schema_version!==1||raw.status!=='exported'||!exact(raw.result,['schema_version','payload_json','payload_sha256']))throw new Error('Invalid redacted envelope.');
 const b=raw.result;if(b.schema_version!==1||typeof b.payload_json!=='string'||b.payload_json.length>4*1024*1024||typeof b.payload_sha256!=='string'||!/^sha256:[a-f0-9]{64}$/.test(b.payload_sha256))throw new Error('Invalid redacted digest.');
 const bytes=new TextEncoder().encode(b.payload_json);if(bytes.length>4*1024*1024)throw new Error('Report size limit.');
 const digest='sha256:'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
 if(digest!==b.payload_sha256)throw new Error('Redacted report checksum mismatch.');
 const p:unknown=JSON.parse(b.payload_json);
 if(!exact(p,['schema_version','report_version','tenant_alias','snapshot_alias','source_alias','snapshot_digest_alias','edge_digest_alias','query','rules','status','truncation_reason','expanded_vertices','examined_edges','cycle_edges','cycle_report_truncated','ranking_coverage','ranking','paths','entities','assertions','authoritative_access_decision','inventory_mutated'])||p.schema_version!==1||p.report_version!=='privattice-redacted-analysis-v1'||!alias(p.tenant_alias,'tenant')||!alias(p.snapshot_alias,'snapshot')||!alias(p.source_alias,'source')||!alias(p.snapshot_digest_alias,'digest')||!alias(p.edge_digest_alias,'edgehash')||p.authoritative_access_decision!==false||p.inventory_mutated!==false)throw new Error('Invalid redacted payload.');
 const q=p.query;if(!exact(q,['source_entity_id','target_entity_id','max_depth','max_paths','max_expanded_vertices','deadline_ms'])||!alias(q.source_entity_id,'entity')||!alias(q.target_entity_id,'entity')||q.source_entity_id===q.target_entity_id||q.max_depth!==query.max_depth||q.max_paths!==query.max_paths||q.max_expanded_vertices!==query.max_expanded_vertices||q.deadline_ms!==query.deadline_ms)throw new Error('Invalid redacted query.');
 const rules=p.rules;if(!exact(rules,['traversal_version','risk_weight_version','max_examined_edges','claim'])||rules.traversal_version!=='privattice-bounded-simple-path-v1'||rules.risk_weight_version!=='privattice-risk-v1'||rules.max_examined_edges!==50000||rules.claim!=='potential_access_path')throw new Error('Invalid redacted rules.');
 if((p.status!=='complete'&&p.status!=='partial')||typeof p.truncation_reason!=='string'||(p.status==='complete'?p.truncation_reason!=='':!['PATH_LIMIT','DEPTH_LIMIT','EXPANSION_LIMIT','EDGE_LIMIT','CANCELLED','DEADLINE_EXCEEDED','PROVENANCE_UNAVAILABLE'].includes(p.truncation_reason))||!integer(p.expanded_vertices,0,query.max_expanded_vertices)||!integer(p.examined_edges,0,50000)||typeof p.cycle_report_truncated!=='boolean'||p.ranking_coverage!==(p.status==='complete'?'returned_paths':'partial_returned_paths'))throw new Error('Invalid redacted coverage.');
 if(!Array.isArray(p.entities)||p.entities.length>10000||!Array.isArray(p.assertions)||p.assertions.length>856||!Array.isArray(p.paths)||p.paths.length>query.max_paths||!Array.isArray(p.cycle_edges)||p.cycle_edges.length>256||!Array.isArray(p.ranking)||p.ranking.length!==p.paths.length)throw new Error('Invalid redacted limits.');
 const entities=new Set<string>();for(const e of p.entities){if(!exact(e,['id','kind'])||!alias(e.id,'entity')||!['principal','group','resource'].includes(String(e.kind))||entities.has(e.id))throw new Error('Invalid redacted entity.');entities.add(e.id);}
 if(!entities.has(q.source_entity_id)||!entities.has(q.target_entity_id))throw new Error('Missing query endpoints.');
 const edges=new Map<string,Record<string,unknown>>();
 for(const e of p.assertions){if(!exact(e,['id','from','to','kind','effect','permission_category','record_ref'])||!alias(e.id,'relation')||!alias(e.from,'entity')||!alias(e.to,'entity')||!entities.has(e.from)||!entities.has(e.to)||!alias(e.record_ref,'record')||edges.has(e.id)||!(e.kind==='member_of'&&e.effect==='membership'&&e.permission_category==='none'||e.kind==='grants'&&['allow','deny'].includes(String(e.effect))&&categories.includes(String(e.permission_category))))throw new Error('Invalid redacted assertion.');edges.set(e.id,e);}
 for(const id of p.cycle_edges){if(!alias(id,'relation')||!edges.has(id))throw new Error('Invalid redacted cycle.');}
 const paths:RedactedPath[]=[];
 for(const row of p.paths){
  if(!exact(row,['entity_ids','relationship_ids','record_refs','permission_category','confidence'])||!Array.isArray(row.relationship_ids)||row.relationship_ids.length<1||row.relationship_ids.length>query.max_depth||!Array.isArray(row.entity_ids)||row.entity_ids.length!==row.relationship_ids.length+1||row.entity_ids[0]!==q.source_entity_id||row.entity_ids.at(-1)!==q.target_entity_id||!Array.isArray(row.record_refs)||row.record_refs.length!==row.relationship_ids.length||!categories.includes(String(row.permission_category))||typeof row.confidence!=='number'||!Number.isFinite(row.confidence)||row.confidence<0||row.confidence>1)throw new Error('Invalid redacted path.');
  for(const [i,id] of row.relationship_ids.entries()){if(!alias(id,'relation'))throw new Error('Invalid redacted relationship.');const e=edges.get(id);if(!e||e.from!==row.entity_ids[i]||e.to!==row.entity_ids[i+1]||e.record_ref!==row.record_refs[i]||(i===row.relationship_ids.length-1?e.kind!=='grants'||e.effect!=='allow'||e.permission_category!==row.permission_category:e.kind!=='member_of'))throw new Error('Unbound redacted path.');}
  paths.push(row as RedactedPath);
 }
 const ranked=new Set<number>();for(const [i,entry] of p.ranking.entries()){if(!exact(entry,['path_index','rank','points','confidence_bps'])||!integer(entry.path_index,0,paths.length-1)||ranked.has(entry.path_index)||entry.rank!==i+1||!integer(entry.points,0,100)||!integer(entry.confidence_bps,0,10000))throw new Error('Invalid redacted rank.');ranked.add(entry.path_index);}
 return {bundle:{schema_version:1,payload_json:b.payload_json,payload_sha256:b.payload_sha256},status:p.status,reason:p.truncation_reason,paths};
}
