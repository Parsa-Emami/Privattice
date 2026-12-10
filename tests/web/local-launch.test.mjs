import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after } from 'node:test';
import { startLocal, validateLaunchConfig } from '../../scripts/start-local.mjs';
import { verifyC03Fixtures } from '../../scripts/verify-c03-fixtures.mjs';

const linuxOnly = (name, fn) => test(name, { skip: process.platform !== 'linux' }, fn);
const root = fileURLToPath(new URL('../../', import.meta.url));
const readJson = async path => JSON.parse(await readFile(resolve(root, path), 'utf8'));
const testDataRoot = await mkdtemp(join(tmpdir(), 'privattice-local-launch-'));
let dataSequence = 0;
after(async () => rm(testDataRoot, { recursive: true, force: true }));
async function freePort() {
  const server = createServer();
  await new Promise((accept, reject) => server.once('error', reject).listen(0, '127.0.0.1', accept));
  const port = server.address().port;
  await new Promise(accept => server.close(accept));
  return port;
}
async function isClosed(port) {
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/healthz', { signal: AbortSignal.timeout(300) });
    return false;
  } catch { return true; }
}
async function startOptions(extra = {}) {
  const webPort = await freePort();
  let enginePort = await freePort();
  while (enginePort === webPort) enginePort = await freePort();
  return {
    root,
    webPort,
    enginePort,
    stdio: 'ignore',
    startupTimeoutMs: 8000,
    dataDir: join(testDataRoot, 'store-' + (++dataSequence)),
    ...extra,
  };
}

linuxOnly('C03 positive, negative and malformed fixture contracts are explicit and hash-pinned', async () => {
  const result = await verifyC03Fixtures();
  assert.equal(result.passed, true);
  assert.equal(result.count, 6);
  assert.equal(result.license, 'Apache-2.0');
  const manifest = await readJson('tests/fixtures/privattice/C03/manifest.json');
  const positive = manifest.fixtures.find(item => item.id === 'snapshot-positive');
  const negative = manifest.fixtures.find(item => item.id === 'snapshot-negative');
  assert.equal(positive.expected, 'valid_reference_snapshot');
  assert.deepEqual(negative.expected_errors, ['SNAPSHOT_ENDPOINT_MISSING', 'SNAPSHOT_PROVENANCE_MISSING']);
  const malformedBytes = Buffer.from('{');
  const malformedManifest = structuredClone(manifest);
  malformedManifest.fixtures[0].sha256 = 'sha256:' + createHash('sha256').update(malformedBytes).digest('hex');
  await assert.rejects(
    verifyC03Fixtures({ root, manifest: malformedManifest, read: async () => malformedBytes }),
    error => error.code === 'MALFORMED_FIXTURE_JSON',
  );
});

linuxOnly('launch configuration rejects wildcard binds, port collisions and unavailable providers', async () => {
  const valid = await readJson('tests/fixtures/privattice/C03/launch-valid.json');
  assert.equal(validateLaunchConfig(valid).engine_port, 4304);
  for (const [file, code] of [
    ['launch-invalid-host.json', 'ENGINE_BIND_NOT_LOOPBACK'],
    ['launch-port-collision.json', 'ENGINE_WEB_PORT_COLLISION'],
    ['launch-provider-unavailable.json', 'REQUIRED_PROVIDER_UNAVAILABLE'],
  ]) {
    const fixture = await readJson('tests/fixtures/privattice/C03/' + file);
    assert.throws(() => validateLaunchConfig(fixture), error => error.code === code);
  }
});

linuxOnly('real Go engine exposes health and contract validation, shutdown is clean and restart is deterministic', async () => {
  const options = await startOptions();
  const first = await startLocal(options);
  let firstMeta;
  try {
    const ready = await fetch(first.webAddress + '/readyz').then(response => response.json());
    assert.equal(ready.engineReady, true);
    assert.equal(ready.scope, 'web-and-engine');
    const health = await fetch(first.webAddress + '/api/engine/v1/health');
    assert.equal(health.status, 200);
    const metaResponse = await fetch(first.webAddress + '/api/engine/v1/meta');
    assert.equal(metaResponse.status, 200);
    firstMeta = await metaResponse.json();
    assert.equal(firstMeta.schemaVersion, 1);
    assert.equal(firstMeta.apiVersion, 'v1');
    assert.equal(firstMeta.service, 'privattice-engine');
    assert.equal(firstMeta.status, 'ready');
    assert.equal(firstMeta.domainReady, false);
    assert.deepEqual(firstMeta.capabilities, ['health', 'contract-validation', 'snapshot-storage']);
    assert.equal(firstMeta.storageReady, true);
    assert.equal((await fetch(first.webAddress + '/api/v1/inventory')).status, 404);
  } finally {
    await first.stop();
  }
  assert.equal(await isClosed(options.webPort), true);
  assert.equal(await isClosed(options.enginePort), true);

  const second = await startLocal(options);
  try {
    const secondMeta = await fetch(second.webAddress + '/api/engine/v1/meta').then(response => response.json());
    assert.deepEqual(secondMeta, firstMeta);
  } finally {
    await second.stop();
  }
  assert.equal(await isClosed(options.webPort), true);
  assert.equal(await isClosed(options.enginePort), true);
});

linuxOnly('missing engine binary fails explicitly without starting the web shell', async () => {
  const options = await startOptions({ engineBinary: resolve(root, 'dist/engine/does-not-exist') });
  await assert.rejects(startLocal(options), error => error.code === 'ENGINE_BINARY_MISSING');
  assert.equal(await isClosed(options.webPort), true);
  assert.equal(await isClosed(options.enginePort), true);
});

linuxOnly('occupied web port terminates the already-started engine instead of leaving an orphan', async () => {
  const blocker = createServer();
  await new Promise((accept, reject) => blocker.once('error', reject).listen(0, '127.0.0.1', accept));
  const webPort = blocker.address().port;
  const enginePort = await freePort();
  try {
    await assert.rejects(
      startLocal({ root, webPort, enginePort, stdio: 'ignore', startupTimeoutMs: 8000, dataDir: join(testDataRoot, 'store-' + (++dataSequence)) }),
      error => error.code === 'WEB_PORT_IN_USE',
    );
    assert.equal(await isClosed(enginePort), true);
  } finally {
    await new Promise(accept => blocker.close(accept));
  }
});

linuxOnly('engine crash closes the web listener and is reported as an unexpected exit', async () => {
  const options = await startOptions();
  const instance = await startLocal(options);
  instance.engineProcess.kill('SIGKILL');
  const outcome = await instance.closed;
  assert.equal(outcome.unexpected, true);
  assert.equal(await isClosed(options.webPort), true);
  assert.equal(await isClosed(options.enginePort), true);
});

linuxOnly('startup cancellation terminates the engine before the web listener is opened', async () => {
  const options = await startOptions();
  const controller = new AbortController();
  const originalFetch = globalThis.fetch;
  let intercepted = false;
  globalThis.fetch = async (input, init) => {
    if (!intercepted && String(input).endsWith('/healthz')) {
      intercepted = true;
      controller.abort();
      throw new Error('synthetic readiness delay');
    }
    return originalFetch(input, init);
  };
  try {
    await assert.rejects(
      startLocal({ ...options, signal: controller.signal }),
      error => error.code === 'STARTUP_CANCELLED',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(intercepted, true);
  assert.equal(await isClosed(options.webPort), true);
  assert.equal(await isClosed(options.enginePort), true);
});

linuxOnly('cancellation stops both supervised processes cleanly', async () => {
  const controller = new AbortController();
  const options = await startOptions({ signal: controller.signal });
  const instance = await startLocal(options);
  controller.abort();
  const outcome = await instance.closed;
  assert.equal(outcome.unexpected, false);
  assert.equal(await isClosed(options.webPort), true);
  assert.equal(await isClosed(options.enginePort), true);
});
