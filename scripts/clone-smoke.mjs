import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'oss-clone-'));
let server;

function run(command, args, cwd, options = {}) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, ...options });
  if (result.status !== 0) throw new Error(command + ' failed: ' + (result.stdout ?? '') + (result.stderr ?? result.error?.message ?? ''));
  return result.stdout.trim();
}
async function freePort() {
  const server = createServer();
  await new Promise((accept, reject) => server.once('error', reject).listen(0, '127.0.0.1', accept));
  const port = server.address().port;
  await new Promise(accept => server.close(accept));
  return port;
}
async function isPortClosed(port) {
  try { await fetch('http://127.0.0.1:' + port + '/healthz', { signal: AbortSignal.timeout(250) }); return false; }
  catch { return true; }
}
async function waitForReady(base, child) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Supervised local runtime exited during clone smoke.');
    try {
      const response = await fetch(base + '/readyz', { cache: 'no-store', signal: AbortSignal.timeout(500) });
      if (response.ok) {
        const state = await response.json();
        if (state.engineReady === true && state.scope === 'web-and-engine') return state;
      }
    } catch {}
    await new Promise(accept => setTimeout(accept, 100));
  }
  throw new Error('Clone-to-run web/engine readiness deadline exceeded.');
}

try {
  const tree = run('git', ['write-tree'], root);
  const identity = { ...process.env, GIT_AUTHOR_NAME: 'Clone smoke', GIT_AUTHOR_EMAIL: 'clone@example.invalid', GIT_COMMITTER_NAME: 'Clone smoke', GIT_COMMITTER_EMAIL: 'clone@example.invalid' };
  const commit = run('git', ['commit-tree', tree, '-m', 'temporary staged source proof'], root, { env: identity });
  const source = join(temp, 'source.git');
  run('git', ['init', '--bare', '--quiet', source], temp);
  const objects = resolve(root, run('git', ['rev-parse', '--git-path', 'objects'], root));
  await mkdir(join(source, 'objects', 'info'), { recursive: true });
  await writeFile(join(source, 'objects', 'info', 'alternates'), objects + '\n');
  run('git', ['--git-dir=' + source, 'update-ref', 'refs/heads/snapshot', commit], temp);
  const checkout = join(temp, 'checkout');
  run('git', ['clone', '--quiet', '--no-local', '--branch', 'snapshot', source, checkout], temp);
  if (run('git', ['rev-parse', 'HEAD^{tree}'], checkout) !== tree) throw new Error('Cloned tree differs from index');
  if (!process.env.npm_execpath) throw new Error('Invoke through npm run test:clone.');
  run(process.execPath, [process.env.npm_execpath, 'run', 'setup'], checkout);

  const webPort = await freePort();
  let enginePort = await freePort();
  while (enginePort === webPort) enginePort = await freePort();
  server = spawn(process.execPath, [process.env.npm_execpath, 'start', '--', '--port', String(webPort), '--engine-port', String(enginePort)], {
    cwd: checkout, stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32',
  });
  const base = 'http://127.0.0.1:' + webPort;
  const state = await waitForReady(base, server);
  if (!(await fetch(base)).ok) throw new Error('Workspace unavailable');
  const meta = await fetch(base + '/api/engine/v1/meta').then(response => response.json());
  if (meta.service !== 'privattice-engine' || meta.domainReady !== false || meta.version !== '0.0.1') throw new Error('Unexpected engine metadata');
  const contractRequest = JSON.parse(await readFile(resolve(checkout, 'tests/fixtures/privattice/C04/request-positive.json'), 'utf8'));
  const contractResponse = await fetch(base + '/api/engine/v1/contracts/validate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(contractRequest),
  });
  const contractResult = await contractResponse.json();
  if (contractResponse.status !== 200 || contractResult.status !== 'accepted'
    || contractResult.result?.entity_count !== 3 || contractResult.result?.persisted !== false
    || contractResult.result?.graph_projection_created !== false) {
    throw new Error('Clone smoke snapshot contract validation failed.');
  }
  if ((await fetch(base + '/api/v1/inventory')).status !== 404) throw new Error('Unimplemented domain endpoint must not return success');
  if (process.platform !== 'win32') process.kill(-server.pid, 'SIGTERM');
  else server.kill('SIGTERM');
  await new Promise((accept, reject) => {
    if (server.exitCode !== null || server.signalCode !== null) return accept();
    const timer = setTimeout(() => reject(new Error('npm start supervisor did not exit after SIGTERM')), 8000);
    server.once('exit', () => { clearTimeout(timer); accept(); });
  });
  const closeDeadline = Date.now() + 3000;
  while (Date.now() < closeDeadline) {
    const [webClosed, engineClosed] = await Promise.all([isPortClosed(webPort), isPortClosed(enginePort)]);
    if (webClosed && engineClosed) break;
    await new Promise(accept => setTimeout(accept, 100));
  }
  if (!(await isPortClosed(webPort)) || !(await isPortClosed(enginePort))) throw new Error('Supervisor left a web or engine listener running after shutdown.');
  console.log(JSON.stringify({
    passed: true, stagedTree: tree,
    proof: 'real git clone -> npm run setup -> npm start -> same-origin health and snapshot validation -> graceful process-group shutdown',
    engineReady: state.engineReady, contractValidation: true, domainReady: false, coreReady: false,
  }));
} finally {
  if (server && server.exitCode === null && server.signalCode === null) {
    if (process.platform !== 'win32' && server.pid) process.kill(-server.pid, 'SIGTERM');
    else server.kill('SIGTERM');
    await new Promise(accept => server.once('exit', accept));
  }
  await rm(temp, { recursive: true, force: true });
}
