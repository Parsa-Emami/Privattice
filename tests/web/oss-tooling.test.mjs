import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setup, supportedGo, supportedNode } from '../../scripts/oss-bootstrap.mjs';
import { validate } from '../../scripts/roadmap.mjs';

const goVersion = '1.27.5';
function successfulRunner(calls = []) {
  return (command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'go' && args[0] === 'version') return { status: 0, stdout: 'go version go' + goVersion + ' linux/amd64\n' };
    return { status: 0, stdout: '' };
  };
}

test('setup requires the exact pinned Node and Go toolchains and builds the engine', async () => {
  const minimum = (await readFile(new URL('../../.nvmrc', import.meta.url), 'utf8')).trim();
  assert.equal(supportedNode('v24.22.3'), false);
  assert.equal(supportedNode(minimum), true);
  assert.equal(supportedNode('v25.1.0'), false);
  assert.equal(supportedNode('not-a-version'), false);
  assert.equal(supportedGo('go version go1.27.5 linux/amd64'), true);
  assert.equal(supportedGo('go version go1.27.4 linux/amd64'), false);
  assert.throws(() => setup(['--unknown'], successfulRunner(), 'v24.24.0'), /options/);
  assert.throws(() => setup(['--check'], () => ({ status: 127, error: new Error('missing go') }), 'v24.24.0'), /Go 1\.27\.5 is required/);
  assert.throws(() => setup(['--check'], () => ({ status: 0, stdout: 'go version go1.27.4 linux/amd64' }), 'v24.24.0'), /Expected Go 1\.27\.5/);

  const prior = process.env.npm_execpath;
  process.env.npm_execpath ??= 'test-npm';
  try {
    const calls = [];
    const checked = setup(['--check'], successfulRunner(calls), 'v24.24.0');
    assert.equal(checked.executed, false);
    assert.equal(checked.engineBuilt, false);
    assert.equal(calls.length, 1);
    assert.equal(checked.goVersion, goVersion);
  } finally {
    if (prior === undefined) delete process.env.npm_execpath;
    else process.env.npm_execpath = prior;
  }
});

test('setup stops on web build and Go build failures; partial setup never reports success', () => {
  const prior = process.env.npm_execpath;
  process.env.npm_execpath ??= 'test-npm';
  try {
    const failWeb = (command, args) => {
      if (command === 'go' && args[0] === 'version') return { status: 0, stdout: 'go version go1.27.5 linux/amd64' };
      return { status: 1, stdout: '', error: new Error('web build failed') };
    };
    assert.throws(() => setup(['--skip-install'], failWeb, 'v24.24.0'), /Setup failed at npm run build/);
    const failGo = (command, args) => {
      if (command === 'go' && args[0] === 'version') return { status: 0, stdout: 'go version go1.27.5 linux/amd64' };
      if (command === process.execPath) return { status: 0, stdout: '' };
      return { status: 1, stdout: '', error: new Error('compiler failed') };
    };
    assert.throws(() => setup(['--skip-install'], failGo, 'v24.24.0'), /Setup failed while building the Go/);
  } finally {
    if (prior === undefined) delete process.env.npm_execpath;
    else process.env.npm_execpath = prior;
  }
});

test('roadmap rejects absent resources, escaping paths and unproved completion', async () => {
  const read = async path => JSON.parse(await readFile(new URL('../../' + path, import.meta.url), 'utf8'));
  const values = await Promise.all(['plans/roadmap.json', 'plans/progress.json', 'plans/requirements.json', 'plans/release-gates.json'].map(read));
  assert.deepEqual(validate(...values), []);
  const missing = structuredClone(values);
  delete missing[0].commits[6].resources.fixture;
  assert.ok(validate(...missing).some(error => error.includes('resources')));
  const unsafe = structuredClone(values);
  unsafe[0].commits[6].deliverables.push('../escape');
  assert.ok(validate(...unsafe).some(error => error.includes('unsafe')));
  const circular = structuredClone(values);
  circular[0].commits[0].verification_commands[1].introduced_by = 'C06';
  assert.ok(validate(...circular).some(error => error.includes('future task')));
  const unsafeFixture = structuredClone(values);
  unsafeFixture[0].commits[6].resources.fixture.path = '../escape';
  assert.ok(validate(...unsafeFixture).some(error => error.includes('unsafe')));
  const fake = structuredClone(values);
  // Explicitly remove proof: the fixture must remain invalid even after C07 is verified.
  fake[1].commits[6].status = 'verified';
  fake[1].commits[6].source_identity = null;
  fake[1].commits[6].evidence = [];
  assert.ok(validate(...fake).some(error => error.includes('C07: unproved')));
  // A verified task must also fail if a required dependency is not verified.
  const brokenDependency = structuredClone(values);
  brokenDependency[1].commits[6].status = 'verified';
  brokenDependency[1].commits[6].source_identity = 'sha256:' + 'a'.repeat(64);
  brokenDependency[1].commits[6].evidence = ['docs/evidence/C07.json'];
  brokenDependency[1].commits[5].status = 'planned';
  assert.ok(validate(...brokenDependency).some(error => error.includes('C07: unproved')));
});
