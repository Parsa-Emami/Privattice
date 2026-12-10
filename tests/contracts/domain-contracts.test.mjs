import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLocal } from '../../scripts/start-local.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const fixtureRoot = resolve(root, 'tests/fixtures/privattice/C04');
const manifest = JSON.parse(await readFile(resolve(fixtureRoot, 'manifest.json'), 'utf8'));
const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
let instance;
let dataDir;

async function freePort(excluded = new Set()) {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const { port } = server.address();
  await new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
  if (excluded.has(port)) return freePort(excluded);
  excluded.add(port);
  return port;
}

before(async () => {
  const ports = new Set();
  const webPort = await freePort(ports);
  const enginePort = await freePort(ports);
  dataDir = await mkdtemp(join(tmpdir(), 'privattice-contract-tests-'));
  instance = await startLocal({ root, webPort, enginePort, stdio: 'ignore', dataDir });
});

after(async () => {
  await instance?.stop();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

async function postThroughWeb(body, contentType = 'application/json') {
  return fetch(instance.webAddress + '/api/engine/v1/contracts/validate', {
    method: 'POST',
    headers: { 'content-type': contentType, accept: 'application/json' },
    body,
  });
}

test('C04 fixture manifest is hash-pinned and Apache-2.0 synthetic data only', async () => {
  assert.equal(manifest.schema_version, 1);
  assert.equal(manifest.license, 'Apache-2.0');
  assert.equal(manifest.provenance.contains_real_customer_data, false);
  assert.equal(manifest.fixtures.length, 11);
  for (const fixture of manifest.fixtures) {
    const bytes = await readFile(resolve(root, fixture.path));
    const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    assert.equal(digest, fixture.sha256, fixture.id + ' fixture hash mismatch');
    assert.equal(fixture.license, 'Apache-2.0');
  }
});

test('actual Go engine validates positive and rejects negative/versioned fixtures', async () => {
  for (const fixture of manifest.fixtures) {
    const fixtureBytes = await readFile(resolve(root, fixture.path));
    const body = fixture.id === 'malformed' ? JSON.parse(fixtureBytes.toString('utf8')) : fixtureBytes;
    const response = await postThroughWeb(body);
    assert.equal(response.status, fixture.expected_status, fixture.id + ' HTTP status');
    const payload = await response.json();
    assert.equal(payload.status, fixture.expected_status === 200 ? 'accepted' : 'rejected', fixture.id + ' result status');
    const codes = payload.errors.map(issue => issue.code).sort();
    assert.deepEqual(codes, [...fixture.expected_error_codes].sort(), fixture.id + ' error codes');
    if (fixture.id === 'positive') {
      assert.equal(payload.result.entity_count, 3);
      assert.equal(payload.result.relationship_count, 2);
      assert.equal(payload.result.accepted_for_validation, true);
      assert.equal(payload.result.persisted, false);
      assert.equal(payload.result.graph_projection_created, false);
    }
  }
});

test('same-origin proxy allows only JSON POST on the contract route', async () => {
  const get = await fetch(instance.webAddress + '/api/engine/v1/contracts/validate');
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  const wrongType = await postThroughWeb('{}', 'text/plain');
  assert.equal(wrongType.status, 415);
});

test('actual Go validator enforces the request byte limit', async () => {
  const oversized = Buffer.alloc(MAX_REQUEST_BYTES + 1, 0x20);
  const response = await fetch(instance.engineAddress + '/api/v1/contracts/validate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: oversized,
  });
  assert.equal(response.status, 413);
  const payload = await response.json();
  assert.equal(payload.errors[0].code, 'REQUEST_TOO_LARGE');
});
