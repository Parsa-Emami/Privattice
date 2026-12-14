import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWebServer } from './serve-web.mjs';
import { validateRuntimeConfig } from '../apps/web/src/lib/runtime-config.mjs';

const REPOSITORY_ROOT = fileURLToPath(new URL('../', import.meta.url));
const delay = milliseconds => new Promise(resolveDelay => setTimeout(resolveDelay, milliseconds));

function launchError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isLoopback(host) {
  if (isIP(host) === 0) return false;
  return host === '127.0.0.1' || host === '::1';
}

export function validateLaunchConfig(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw launchError('INVALID_LAUNCH_CONFIG', 'Local runtime configuration must be a JSON object.');
  }
  const allowed = new Set(['schema_version', 'bind_address', 'web_port', 'engine_port', 'required_providers']);
  if (Object.keys(value).some(key => !allowed.has(key)) || value.schema_version !== 1) {
    throw launchError('INVALID_LAUNCH_CONFIG', 'Unsupported local runtime configuration schema or fields.');
  }
  if (typeof value.bind_address !== 'string' || !isLoopback(value.bind_address)) {
    throw launchError('ENGINE_BIND_NOT_LOOPBACK', 'The engine and web server must bind to a numeric loopback address.');
  }
  const validPort = port => Number.isSafeInteger(port) && port >= 1 && port <= 65535;
  if (!validPort(value.web_port) || !validPort(value.engine_port)) {
    throw launchError('INVALID_RUNTIME_PORT', 'Web and engine ports must be integers from 1 through 65535.');
  }
  if (value.web_port === value.engine_port) {
    throw launchError('ENGINE_WEB_PORT_COLLISION', 'The web and engine servers cannot share the same TCP port.');
  }
  if (!Array.isArray(value.required_providers) || value.required_providers.some(provider => typeof provider !== 'string' || !/^[a-z][a-z0-9-]{1,63}$/.test(provider))) {
    throw launchError('INVALID_REQUIRED_PROVIDERS', 'Required providers must be a list of provider identifiers.');
  }
  if (value.required_providers.length > 0) {
    throw launchError('REQUIRED_PROVIDER_UNAVAILABLE', 'This C03 local profile has no external providers. Remove the unsupported provider requirement or implement and pin it in a later task.');
  }
  return Object.freeze({
    schema_version: 1,
    bind_address: value.bind_address,
    web_port: value.web_port,
    engine_port: value.engine_port,
    required_providers: Object.freeze([]),
  });
}

function originFor(host, port) {
  const authority = host.includes(':') ? '[' + host + ']' : host;
  return 'http://' + authority + ':' + port;
}

function engineMetadataIsValid(value) {
  return Boolean(value && value.schemaVersion === 1 && value.apiVersion === 'v1'
    && value.service === 'privattice-engine' && value.status === 'ready'
    && typeof value.version === 'string' && /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(value.version)
    && Array.isArray(value.capabilities) && value.capabilities.length === 3
    && value.capabilities[0] === 'health' && value.capabilities[1] === 'contract-validation'
    && value.capabilities[2] === 'snapshot-storage' && value.storageReady === true && value.domainReady === false);
}

async function waitForEngine({ url, childExit, child, signal, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  let lastFailure = 'engine health endpoint did not respond';
  while (Date.now() < deadline) {
    if (signal?.aborted) throw launchError('STARTUP_CANCELLED', 'Local engine startup was cancelled.');
    const exited = await Promise.race([
      childExit.then(value => ({ kind: 'exit', value })),
      delay(100).then(() => ({ kind: 'wait' })),
    ]);
    if (exited.kind === 'exit') {
      const detail = exited.value.error?.message || 'exit code ' + exited.value.code + (exited.value.signal ? ' (' + exited.value.signal + ')' : '');
      throw launchError('ENGINE_EXITED_DURING_STARTUP', 'The local engine exited before becoming healthy: ' + detail);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw launchError('ENGINE_EXITED_DURING_STARTUP', 'The local engine exited before becoming healthy.');
    }
    try {
      const response = await fetch(url + '/healthz', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(500),
      });
      if (response.ok) {
        const meta = await response.json();
        if (!engineMetadataIsValid(meta)) throw launchError('ENGINE_PROTOCOL_INVALID', 'The local engine returned an unsupported health contract.');
        return meta;
      }
      lastFailure = 'engine health returned HTTP ' + response.status;
    } catch (error) {
      if (error?.code === 'ENGINE_PROTOCOL_INVALID') throw error;
      lastFailure = error instanceof Error ? error.message : String(error);
    }
    await delay(100);
  }
  throw launchError('ENGINE_START_TIMEOUT', 'The local engine did not become healthy within ' + timeoutMs + ' ms: ' + lastFailure);
}

async function listen(server, port, host) {
  await new Promise((accept, reject) => {
    const onError = error => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      accept();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

async function closeServer(server) {
  if (!server?.listening) return;
  const closed = new Promise(accept => server.close(accept));
  const timer = setTimeout(() => server.closeAllConnections(), 3000);
  timer.unref();
  await closed;
  clearTimeout(timer);
}

async function terminateChild(child, childExit, graceMs = 5000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return childExit;
  child.kill('SIGTERM');
  const graceful = await Promise.race([childExit, delay(graceMs).then(() => null)]);
  if (graceful) return graceful;
  child.kill('SIGKILL');
  return childExit;
}

export async function startLocal(options = {}) {
  const root = resolve(options.root ?? REPOSITORY_ROOT);
  const configPath = resolve(root, options.config ?? 'ops/local-runtime.json');
  let rawConfig;
  try {
    rawConfig = JSON.parse(await readFile(configPath, 'utf8'));
  } catch (error) {
    throw launchError('LOCAL_CONFIG_UNAVAILABLE', 'Cannot read local runtime configuration: ' + (error instanceof Error ? error.message : String(error)));
  }
  const launchConfig = validateLaunchConfig({
    ...rawConfig,
    ...(options.host !== undefined ? { bind_address: options.host } : {}),
    ...(options.webPort !== undefined ? { web_port: Number(options.webPort) } : {}),
    ...(options.enginePort !== undefined ? { engine_port: Number(options.enginePort) } : {}),
  });
  if (options.signal?.aborted) throw launchError('STARTUP_CANCELLED', 'Local engine startup was cancelled.');
  const startupTimeoutMs = options.startupTimeoutMs ?? 45000;
  if (!Number.isSafeInteger(startupTimeoutMs) || startupTimeoutMs < 1000 || startupTimeoutMs > 60000) {
    throw launchError('INVALID_STARTUP_TIMEOUT', 'Startup timeout must be between 1000 and 60000 milliseconds.');
  }
  try { await access(resolve(root, options.webRoot ?? 'dist/web', 'index.html')); }
  catch { throw launchError('WEB_ASSETS_MISSING', 'Built web assets are missing. Run npm run setup before npm start.'); }

  const executable = resolve(root, options.engineBinary ?? ('dist/engine/privattice' + (process.platform === 'win32' ? '.exe' : '')));
  try {
    await access(executable);
  } catch {
    throw launchError('ENGINE_BINARY_MISSING', 'The local engine binary is missing. Run npm run setup to build the pinned Go engine.');
  }

  const engineUrl = originFor(launchConfig.bind_address, launchConfig.engine_port);
  const engineArgs = ['--host', launchConfig.bind_address, '--port', String(launchConfig.engine_port)];
  if (options.dataDir !== undefined) {
    if (typeof options.dataDir !== 'string' || !options.dataDir.trim()) throw launchError('INVALID_DATA_DIR', 'Storage dataDir must be a non-empty path.');
    engineArgs.push('--data-dir', resolve(options.dataDir));
  }
  if (options.privateAuthFile !== undefined) {
    if (!options.dataDir || typeof options.privateAuthFile !== 'string' || !options.privateAuthFile.trim()) throw launchError('PRIVATE_CONFIG_INVALID','Private profile requires an explicit data directory and credential policy.');
    engineArgs.push('--private-auth-file',resolve(options.privateAuthFile));
  }
  const child = spawn(executable, engineArgs, {
    cwd: root,
    stdio: options.stdio ?? 'inherit',
    env: { ...process.env, GOTOOLCHAIN: 'local', GOWORK: 'off', GOPROXY: 'off', GOSUMDB: 'off' },
    windowsHide: true,
  });
  const childExit = new Promise(accept => {
    child.once('error', error => accept({ error }));
    child.once('exit', (code, signal) => accept({ code, signal }));
  });

  let webServer;
  try {
    const meta = await waitForEngine({ url: engineUrl, childExit, child, signal: options.signal, timeoutMs: startupTimeoutMs });
    if ((meta.privateProfile===true)!==(options.privateAuthFile!==undefined)) throw launchError('PRIVATE_PROFILE_MISMATCH','Engine did not start in the requested profile.');
    if (options.signal?.aborted) throw launchError('STARTUP_CANCELLED', 'Local engine startup was cancelled.');
    const brand = JSON.parse(await readFile(resolve(root, 'ops/web/brand.json'), 'utf8'));
    const rawWebConfig = JSON.parse(await readFile(resolve(root, 'ops/web/runtime-config.json'), 'utf8'));
    const webConfig = validateRuntimeConfig(rawWebConfig, brand.slug);
    webServer = createWebServer({
      root: resolve(root, options.webRoot ?? 'dist/web'),
      config: webConfig,
      projectId: brand.slug,
      engineUrl,
    });
    webServer.maxRequestsPerSocket = 1000;
    const webPort = launchConfig.web_port;
    try {
      await listen(webServer, webPort, launchConfig.bind_address);
    } catch (error) {
      if (error?.code === 'EADDRINUSE') throw launchError('WEB_PORT_IN_USE', 'The web port ' + webPort + ' is already in use.');
      throw launchError('WEB_START_FAILED', 'The web server could not start: ' + (error instanceof Error ? error.message : String(error)));
    }
    return supervise({ child, childExit, webServer, launchConfig, engineUrl, meta, signal: options.signal });
  } catch (error) {
    await closeServer(webServer);
    await terminateChild(child, childExit);
    throw error;
  }
}

function supervise({ child, childExit, webServer, launchConfig, engineUrl, meta, signal }) {
  let stopping = false;
  let stopPromise;
  let resolved = false;
  let fatalError = null;
  let resolveClosed;
  const closed = new Promise(accept => { resolveClosed = accept; });
  const finish = value => {
    if (resolved) return;
    resolved = true;
    resolveClosed(value);
  };
  const abortListener = () => { void stop(); };
  const exitHandler = async outcome => {
    if (stopping) {
      finish(fatalError ? { unexpected: true, error: fatalError.message, ...outcome } : { unexpected: false, ...outcome });
      return;
    }
    stopping = true;
    await closeServer(webServer);
    signal?.removeEventListener('abort', abortListener);
    finish({ unexpected: true, ...outcome });
  };
  void childExit.then(exitHandler);
  webServer.on('error', error => {
    if (!stopping) {
      fatalError = error;
      void stop();
    }
  });
  async function stop() {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      stopping = true;
      signal?.removeEventListener('abort', abortListener);
      await closeServer(webServer);
      await terminateChild(child, childExit);
      return closed;
    })();
    return stopPromise;
  }
  signal?.addEventListener('abort', abortListener, { once: true });
  if (signal?.aborted) void stop();
  return {
    webServer,
    engineProcess: child,
    webAddress: originFor(launchConfig.bind_address, launchConfig.web_port),
    engineAddress: engineUrl,
    engineMeta: meta,
    closed,
    stop,
  };
}

function parseArgs(args) {
  const result = {};
  const names = new Set(['--host', '--port', '--web-port', '--engine-port', '--config', '--root', '--engine-binary', '--startup-timeout-ms', '--data-dir', '--private-auth-file']);
  for (let index = 0; index < args.length; index += 1) {
    const name = args[index];
    if (name === '--help') return { help: true };
    if (!names.has(name) || !args[index + 1]) throw launchError('INVALID_ARGUMENTS', 'Usage: npm start -- [--host 127.0.0.1] [--port 4303] [--engine-port 4304] [--data-dir /absolute/path] [--config ops/local-runtime.json]');
    const value = args[++index];
    if (name === '--host') result.host = value;
    else if (name === '--port' || name === '--web-port') result.webPort = Number(value);
    else if (name === '--engine-port') result.enginePort = Number(value);
    else if (name === '--config') result.config = value;
    else if (name === '--root') result.root = value;
    else if (name === '--engine-binary') result.engineBinary = value;
    else if (name === '--startup-timeout-ms') result.startupTimeoutMs = Number(value);
    else if (name === '--data-dir') result.dataDir = value;
    else if (name === '--private-auth-file') result.privateAuthFile = value;
  }
  return result;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: npm start -- [--host 127.0.0.1] [--port 4303] [--engine-port 4304] [--config ops/local-runtime.json]');
    return;
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    const instance = await startLocal({ ...options, signal: controller.signal });
    console.log(JSON.stringify({
      service: 'privattice-local',
      web: instance.webAddress,
      engine: instance.engineAddress,
      engineReady: true,
      engineVersion: instance.engineMeta.version,
      domainReady: false,
      shutdown: 'SIGINT/SIGTERM',
    }));
    const outcome = await instance.closed;
    if (outcome.unexpected) {
      console.error('Local engine stopped unexpectedly; the web process was closed.');
      process.exitCode = 1;
    }
  } finally {
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    if (error.code !== 'STARTUP_CANCELLED') {
      console.error(typeof error.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)?error.code:'LOCAL_RUNTIME_FAILED');
      process.exitCode = 1;
    }
  });
}
