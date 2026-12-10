import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync, rmSync, renameSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const minimumNodeVersion = readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8').trim();
const pinnedGoVersion = readFileSync(new URL('../.go-version', import.meta.url), 'utf8').trim();
const packageVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const engineBinary = resolve(root, 'dist/engine/privattice' + (process.platform === 'win32' ? '.exe' : ''));

function parseVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(version));
  return match ? match.slice(1).map(Number) : null;
}
function compareVersion(a, b) {
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}
export const supportedNode = (version, minimum = minimumNodeVersion) => {
  const actual = parseVersion(version), floor = parseVersion(minimum);
  return Boolean(actual && floor && actual[0] === 24 && floor[0] === 24 && compareVersion(actual, floor) >= 0);
};
export function supportedGo(output, expected = pinnedGoVersion) {
  const actual = /^go version go(\d+\.\d+\.\d+)\b/m.exec(String(output))?.[1];
  return actual === expected;
}
function goEnvironment(environment) {
  return { ...environment, GOTOOLCHAIN: 'local', GOWORK: 'off', GOPROXY: 'off', GOSUMDB: 'off' };
}
function inspectGo(run, environment) {
  const result = run('go', ['version'], { cwd: root, encoding: 'utf8', env: goEnvironment(environment) });
  if (result.error || result.status !== 0) {
    throw new Error('Go ' + pinnedGoVersion + ' is required. Install the exact version from https://go.dev/dl/ and retry.');
  }
  if (!supportedGo(result.stdout, pinnedGoVersion)) {
    throw new Error('Expected Go ' + pinnedGoVersion + ' but found: ' + String(result.stdout || '').trim());
  }
  return pinnedGoVersion;
}
export function setup(args = [], run = spawnSync, version = process.version, environment = process.env) {
  if (!supportedNode(version)) throw new Error('Use Node.js ' + minimumNodeVersion + ' or a newer Node 24 release.');
  if (args.some(argument => !['--check', '--skip-install'].includes(argument))) throw new Error('Supported setup options: --check, --skip-install');
  const goVersion = inspectGo(run, environment);
  const npmSteps = args.includes('--skip-install') ? [['run', 'build']] : [['ci', '--ignore-scripts', '--no-fund'], ['run', 'build']];
  const temporaryEngineBinary = engineBinary + '.tmp-' + process.pid;
  const buildArgs = ['build', '-trimpath', '-buildvcs=false', '-ldflags', '-X main.version=' + packageVersion, '-o', temporaryEngineBinary, './cmd/privattice'];
  const steps = [...npmSteps, ['go', ...buildArgs]];
  const checkOnly = args.includes('--check');
  if (!checkOnly) {
    rmSync(temporaryEngineBinary, { force: true });
    if (!environment.npm_execpath) throw new Error('Run this command through npm run setup.');
    for (const step of npmSteps) {
      const result = run(process.execPath, [environment.npm_execpath, ...step], { cwd: root, stdio: 'inherit', env: environment });
      if (result.error || result.status !== 0) throw new Error('Setup failed at npm ' + step.join(' '));
    }
    mkdirSync(dirname(engineBinary), { recursive: true });
    const result = run('go', buildArgs, { cwd: root, stdio: 'inherit', env: goEnvironment(environment) });
    if (result.error || result.status !== 0 || !existsSync(temporaryEngineBinary)) {
      rmSync(temporaryEngineBinary, { force: true });
      throw new Error('Setup failed while building the Go ' + goVersion + ' engine.');
    }
    if (process.platform === 'win32') rmSync(engineBinary, { force: true });
    renameSync(temporaryEngineBinary, engineBinary);
  }
  return {
    executed: !checkOnly,
    steps,
    capability: 'local-web-and-go-engine',
    engineBuilt: !checkOnly,
    engineVersion: packageVersion,
    goVersion,
    engineOutput: 'dist/engine/' + (process.platform === 'win32' ? 'privattice.exe' : 'privattice'),
    minimumNodeVersion,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === 'doctor') {
      const nodeSupported = supportedNode(process.version);
      let goSupported = false, goError = null;
      try { inspectGo(spawnSync, process.env); goSupported = true; }
      catch (error) { goError = error.message; }
      const webAssetsBuilt = existsSync(resolve(root, 'dist/web/index.html'));
      const engineBuilt = existsSync(engineBinary);
      let engineVersion = null;
      if (engineBuilt) {
        const result = spawnSync(engineBinary, ['--version'], { cwd: root, encoding: 'utf8' });
        if (result.status === 0 && String(result.stdout).trim() === 'Privattice Engine ' + packageVersion) engineVersion = String(result.stdout).trim();
      }
      const state = JSON.parse(readFileSync(new URL('../plans/project-state.json', import.meta.url), 'utf8'));
      const storagePlatformSupported = process.platform === 'linux';
      const report = { nodeSupported, minimumNodeVersion, goSupported, pinnedGoVersion, goError, webAssetsBuilt, engineBuilt, engineVersion, storagePlatformSupported, storageAdapter: storagePlatformSupported ? 'linux-file-store' : 'unsupported', readiness: state.readiness, coreReady: state.core_ready, start: 'npm start', next: 'npm run plan -- next' };
      console.log(JSON.stringify(report, null, 2));
      if (!nodeSupported || !goSupported || !webAssetsBuilt || !engineBuilt || !engineVersion || !storagePlatformSupported) process.exitCode = 1;
    } else {
      console.log(JSON.stringify({ ...setup(process.argv.slice(3)), start: 'npm start', note: 'The engine exposes health metadata, strict v1 inventory-snapshot validation and Linux-only durable local snapshot commits. Graph analysis, path queries, simulation and remediation remain pending. Full product usability requires C30 and complete OSS v1 requires C40.' }, null, 2));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
