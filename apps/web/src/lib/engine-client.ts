export type EngineMeta = {
  schemaVersion: 1;
  apiVersion: 'v1';
  service: 'privattice-engine';
  status: 'ready';
  version: string;
  capabilities: ['health', 'contract-validation'];
  domainReady: false;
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
    || value.capabilities.length !== 2
    || value.capabilities[0] !== 'health'
    || value.capabilities[1] !== 'contract-validation'
    || value.domainReady !== false) {
    throw new Error('The local engine returned an unsupported engine contract.');
  }
  return value as EngineMeta;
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
