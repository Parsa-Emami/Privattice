import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEngineMeta, parseSnapshotCommitResponse } from '../../apps/web/src/lib/engine-client.ts';

const meta = {
  schemaVersion: 1, apiVersion: 'v1', service: 'privattice-engine',
  status: 'ready', version: '0.0.1',
  capabilities: ['health', 'contract-validation', 'snapshot-storage'],
  storageReady: true, domainReady: false,
};

test('C05 client accepts real engine version and rejects malformed versions', () => {
  for (const version of ['0.0.1', '1.2.3-rc.1']) {
    assert.equal(parseEngineMeta({ ...meta, version }).version, version);
  }
  for (const version of ['0x0x1', '0.0', 'not-a-version', '0.0.1 garbage', '']) {
    assert.throws(() => parseEngineMeta({ ...meta, version }), /unsupported engine contract/);
  }
});

test('C05 client rejects incomplete or exaggerated engine capabilities', () => {
  for (const changed of [
    { storageReady: false }, { domainReady: true },
    { capabilities: ['health', 'contract-validation'] },
    { service: 'unexpected' }, { status: 'unavailable' }, { apiVersion: 'v2' },
  ]) {
    assert.throws(() => parseEngineMeta({ ...meta, ...changed }), /unsupported engine contract/);
  }
});

test('C05 client accepts durable result only for matching operation and revision', () => {
  const payload = {
    schema_version: 1, api_version: 'v1', request_id: 'op-1',
    status: 'committed', errors: [],
    result: { operation_id: 'op-1', tenant_id: 'tenant:demo', snapshot_id: 'snapshot:demo',
      revision: 1, snapshot_sha256: 'sha256:' + 'a'.repeat(64), bytes: 128,
      committed_at: '2026-12-01T12:00:00Z', persisted: true,
      graph_projection_created: false, replayed: false, created: true },
  };
  assert.equal(parseSnapshotCommitResponse(payload).result.revision, 1);
  for (const changed of [{ persisted: false }, { revision: 0 }, { operation_id: 'op-2' },
    { graph_projection_created: true }, { snapshot_sha256: 'invalid' }, { replayed: true }]) {
    assert.throws(() => parseSnapshotCommitResponse({ ...payload, result: { ...payload.result, ...changed } }), /unsupported storage commit contract/);
  }
});
