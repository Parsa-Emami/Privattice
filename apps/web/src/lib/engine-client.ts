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
