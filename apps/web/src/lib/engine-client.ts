export type EngineMeta = {
  schemaVersion: 1;
  apiVersion: 'v1';
  service: 'privattice-engine';
  status: 'ready';
  version: string;
  capabilities: ['health', 'contract-validation', 'snapshot-storage'];
  storageReady: true;
  domainReady: false;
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
    || value.domainReady !== false) {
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
  const response = await fetch(apiBasePath + '/engine/v1/meta', {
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
  const response = await fetch(apiBasePath + '/engine/v1/snapshots', {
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
  const response = await fetch(apiBasePath + (previous ? '/engine/v1/graph/rebuild' : '/engine/v1/graph/projection'), {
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
export type PathQueryResult = {status:'complete'|'partial';claim:'potential_access_path';authoritative_access_decision:false;truncated:boolean;truncation_reason?:string;paths:PotentialPath[];expanded_vertices:number;examined_edges:number;cycle_report_truncated:boolean;ranking:RiskRanking};
export async function queryPaths(apiBasePath:string,projection:ProjectionSummary,source:string,target:string,maxDepth:number,maxPaths:number,signal?:AbortSignal,maxExpanded=10000,deadlineMS=2000):Promise<PathQueryResult>{
  if(apiBasePath!=='/api')throw new Error('Only the same-origin engine API is supported.');
  const response=await fetch(apiBasePath+'/engine/v1/graph/paths',{method:'POST',cache:'no-store',credentials:'omit',redirect:'error',signal,headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify({schema_version:1,tenant_id:projection.tenant_id,snapshot_id:projection.snapshot_id,snapshot_sha256:projection.snapshot_sha256,edge_set_hash:projection.edge_set_hash,query:{source_entity_id:source,target_entity_id:target,max_depth:maxDepth,max_paths:maxPaths,max_expanded_vertices:maxExpanded,deadline_ms:deadlineMS}})});
  const payload:unknown=await response.json();
  if(!response.ok)throw new Error(isRecord(payload)&&typeof payload.error==='string'?payload.error:'Path query failed.');
  if(!isRecord(payload)||payload.schema_version!==1||!isRecord(payload.result))throw new Error('Unsupported path result.');
  const v=payload.result;
  const strings=(x:unknown,n:number)=>Array.isArray(x)&&x.length===n&&x.every(s=>typeof s==='string');
  if(v.schema_version!==1||v.snapshot_id!==projection.snapshot_id||v.tenant_id!==projection.tenant_id||v.snapshot_revision!==projection.snapshot_revision||v.snapshot_sha256!==projection.snapshot_sha256||v.edge_set_hash!==projection.edge_set_hash||
    (v.status!=='complete'&&v.status!=='partial')||v.status!==payload.status||v.claim!=='potential_access_path'||v.authoritative_access_decision!==false||
    v.truncated!==(v.status==='partial')||(v.truncated&&typeof v.truncation_reason!=='string')||!Array.isArray(v.paths)||v.paths.length>maxPaths||
    typeof v.expanded_vertices!=='number'||!Number.isSafeInteger(v.expanded_vertices)||v.expanded_vertices<0||v.expanded_vertices>maxExpanded||typeof v.cycle_report_truncated!=='boolean'||
    typeof v.examined_edges!=='number'||!Number.isSafeInteger(v.examined_edges)||v.examined_edges<0||v.examined_edges>50000||
    !v.paths.every(x=>isRecord(x)&&Array.isArray(x.relationship_ids)&&x.relationship_ids.length>=1&&x.relationship_ids.length<=maxDepth&&strings(x.relationship_ids,x.relationship_ids.length)&&strings(x.entity_ids,x.relationship_ids.length+1)&&strings(x.provenance_record_refs,x.relationship_ids.length)&&typeof x.permission==='string'&&typeof x.confidence==='number'&&Number.isFinite(x.confidence)&&x.confidence>=0&&x.confidence<=1))throw new Error('Invalid path result.');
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
