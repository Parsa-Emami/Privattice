import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, rename, chmod, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLocal } from '../../scripts/start-local.mjs';

const linuxOnly = (name, fn) => test(name, { skip: process.platform !== 'linux' }, fn);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const fixtureRoot = resolve(root, 'tests/fixtures/privattice/C04');
const manifest = JSON.parse(await readFile(resolve(fixtureRoot, 'manifest.json'), 'utf8'));
const storageFixtureRoot = resolve(root, 'tests/fixtures/privattice/C05');
const storageManifest = JSON.parse(await readFile(resolve(storageFixtureRoot, 'manifest.json'), 'utf8'));
const storageCommitSchema = JSON.parse(await readFile(resolve(root, 'contracts/storage-commit.schema.json'), 'utf8'));
const storageResultSchema = JSON.parse(await readFile(resolve(root, 'contracts/storage-result.schema.json'), 'utf8'));
const inputSchema = JSON.parse(await readFile(resolve(root, 'contracts/input.schema.json'), 'utf8'));
const resultSchema = JSON.parse(await readFile(resolve(root, 'contracts/result.schema.json'), 'utf8'));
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
  if (process.platform !== 'linux') return;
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

async function postCommitThroughWeb(body, contentType = 'application/json') {
  return fetch(instance.webAddress + '/api/engine/v1/snapshots', {
    method: 'POST',
    headers: { 'content-type': contentType, accept: 'application/json' },
    body,
  });
}

linuxOnly('C04 fixture manifest is hash-pinned and Apache-2.0 synthetic data only', async () => {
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

linuxOnly('actual Go engine validates positive and rejects negative/versioned fixtures', async () => {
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

linuxOnly('same-origin proxy allows only JSON POST on the contract route', async () => {
  const get = await fetch(instance.webAddress + '/api/engine/v1/contracts/validate');
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  const wrongType = await postThroughWeb('{}', 'text/plain');
  assert.equal(wrongType.status, 415);
});


linuxOnly('C05 commit schemas are self-contained strict v1 contracts', () => {
  assert.equal(storageCommitSchema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(storageCommitSchema.additionalProperties, false);
  assert.deepEqual(storageCommitSchema.required, ['schema_version', 'api_version', 'request_id', 'snapshot']);
  assert.equal(storageCommitSchema.properties.snapshot.$ref, '#/$defs/snapshot');
  assert.equal(storageCommitSchema.properties.request_id.$ref, '#/$defs/requestId');
  assert.equal(storageCommitSchema.$defs.snapshot.additionalProperties, false);
  assert.deepEqual(storageCommitSchema.$defs, inputSchema.$defs, 'C05 snapshot definitions must remain aligned with C04 input schema');
  assert.equal(storageResultSchema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.deepEqual(storageResultSchema.$defs.validation_error, resultSchema.$defs.error, 'C05 validation errors must remain aligned with C04 result schema');
  assert.equal(storageResultSchema.$defs.commit_result.properties.persisted.const, true);
  assert.equal(storageResultSchema.$defs.commit_result.properties.graph_projection_created.const, false);
  assert.ok(storageResultSchema.$defs.storage_error.properties.code.enum.includes('DUPLICATE_JSON_KEY'));
});

linuxOnly('C05 fixtures are hash-pinned Apache-2.0 synthetic data', async () => {
  assert.equal(storageManifest.schema_version, 1);
  assert.equal(storageManifest.license, 'Apache-2.0');
  assert.equal(storageManifest.provenance.contains_real_customer_data, false);
  assert.equal(storageManifest.fixtures.length, 4);
  for (const fixture of storageManifest.fixtures) {
    const bytes = await readFile(resolve(root, fixture.path));
    const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    assert.equal(digest, fixture.sha256, fixture.id + ' fixture hash mismatch');
    assert.equal(fixture.license, 'Apache-2.0');
  }
});

linuxOnly('actual Go engine durably commits a snapshot and replays the same operation ID', async () => {
  const body = await readFile(resolve(storageFixtureRoot, 'commit-positive.json'));
  const first = await postCommitThroughWeb(body);
  assert.equal(first.status, 200);
  const committed = await first.json();
  assert.equal(committed.status, 'committed');
  assert.equal(committed.result.persisted, true);
  assert.equal(committed.result.graph_projection_created, false);
  assert.equal(committed.result.revision, 1);
  assert.match(committed.result.snapshot_sha256, /^sha256:[a-f0-9]{64}$/);
  const replay = await postCommitThroughWeb(body);
  assert.equal(replay.status, 200);
  const replayed = await replay.json();
  assert.equal(replayed.status, 'replayed');
  assert.equal(replayed.result.replayed, true);
  assert.equal(replayed.result.revision, committed.result.revision);

  const operationConflict = JSON.parse(body.toString('utf8'));
  operationConflict.snapshot.entities[0].display_name = 'Alice Changed';
  const operationConflictResponse = await postCommitThroughWeb(JSON.stringify(operationConflict));
  assert.equal(operationConflictResponse.status, 409);
  assert.equal((await operationConflictResponse.json()).errors[0].code, 'OPERATION_ID_CONFLICT');

  const snapshotConflict = JSON.parse(body.toString('utf8'));
  snapshotConflict.request_id = 'c05-op-snapshot-conflict';
  snapshotConflict.snapshot.entities[0].display_name = 'Alice Changed';
  const snapshotConflictResponse = await postCommitThroughWeb(JSON.stringify(snapshotConflict));
  assert.equal(snapshotConflictResponse.status, 409);
  assert.equal((await snapshotConflictResponse.json()).errors[0].code, 'SNAPSHOT_ID_CONFLICT');
});

linuxOnly('C05 commit endpoint rejects tenant mismatch, invalid IDs, unknown fields and duplicate JSON keys', async () => {
  for (const fixture of storageManifest.fixtures.filter(item => item.id !== 'positive')) {
    const body = await readFile(resolve(root, fixture.path));
    const response = await postCommitThroughWeb(body);
    assert.equal(response.status, fixture.expected_status, fixture.id + ' HTTP status');
    const payload = await response.json();
    assert.equal(payload.status, 'rejected');
    assert.deepEqual(payload.errors.map(issue => issue.code).sort(), [...fixture.expected_error_codes].sort());
    if (fixture.id === 'invalid-request-id') assert.equal(payload.request_id, null);
  }
  const duplicate = '{"schema_version":1,"schema_version":1,"api_version":"v1","request_id":"c05-duplicate","snapshot":{}}';
  const duplicateResponse = await postCommitThroughWeb(duplicate);
  assert.equal(duplicateResponse.status, 400);
  assert.equal((await duplicateResponse.json()).errors[0].code, 'DUPLICATE_JSON_KEY');
});

linuxOnly('same-origin proxy limits snapshot commits to JSON POST', async () => {
  const get = await fetch(instance.webAddress + '/api/engine/v1/snapshots');
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  const wrongType = await postCommitThroughWeb('{}', 'text/plain');
  assert.equal(wrongType.status, 415);
});

linuxOnly('actual Go validator enforces the request byte limit', async () => {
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

linuxOnly('C08 normalization through real engine is order-independent and does not alter stored authority', async () => {
  const input = JSON.parse(await readFile(resolve(fixtureRoot,'request-positive.json'),'utf8'));
  const first = await postThroughWeb(JSON.stringify(input));
  assert.equal(first.status,200);
  const a = await first.json();
  input.snapshot.entities.reverse();input.snapshot.relationships.reverse();
  const second = await postThroughWeb(JSON.stringify(input));
  assert.equal(second.status,200);
  const b = await second.json();
  assert.equal(a.result.normalized_edge_hash,'sha256:a33e36f6dad16624a62ada7dec0314c1fa8297923f78b16894ca5ab96b13275d');
  assert.equal(b.result.normalized_edge_hash,a.result.normalized_edge_hash);
  assert.equal(b.result.persisted,false);
  assert.equal(b.result.graph_projection_created,false);
});

linuxOnly('C09 real engine exposes conflicting assertions without resolving authorization', async () => {
  const source = JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C09/commit-conflicting.json'),'utf8'));
  const body = { ...source, operation:'validate_inventory_snapshot' };
  const response = await postThroughWeb(JSON.stringify(body));
  assert.equal(response.status,200);
  const result = (await response.json()).result;
  const inspection = result.provenance_inspection;
  assert.equal(inspection.authorization_decision,false);
  assert.equal(inspection.conflict_group_count,1);
  assert.equal(inspection.assertions.length,3);
  const conflict = inspection.assertions.filter(a=>a.conflicting);
  assert.deepEqual(conflict.map(a=>a.effect).sort(),['allow','deny']);
  assert.equal(conflict.find(a=>a.effect==='deny').provenance.record_ref,'acl/acl-002');
  assert.equal(conflict.find(a=>a.effect==='deny').confidence.score,0.72);
  assert.equal(result.persisted,false);
  assert.equal(result.graph_projection_created,false);
  body.snapshot.relationships.reverse();
  const reordered = await postThroughWeb(JSON.stringify(body));
  assert.equal(reordered.status,200);
  assert.deepEqual((await reordered.json()).result.provenance_inspection,inspection);
  const bad = JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C09/commit-missing-provenance.json'),'utf8'));
  const rejected = await postThroughWeb(JSON.stringify({...bad,operation:'validate_inventory_snapshot'}));
  assert.equal(rejected.status,422);
  const error = await rejected.json();
  assert.equal(error.result,null);
  assert.ok(error.errors.some(e=>e.code==='RELATIONSHIP_PROVENANCE_REQUIRED'));
});

linuxOnly('C10 real commit route acknowledges complete revision once and rejects incomplete snapshot', async () => {
  const source = JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C10/commit-conflicting.json'),'utf8'));
  const first = await postCommitThroughWeb(JSON.stringify(source));
  assert.equal(first.status,200);
  const a = await first.json();
  assert.equal(a.result.persisted,true);
  assert.equal(a.result.graph_projection_created,false);
  assert.equal(a.result.operation_id,source.request_id);
  const replay = await postCommitThroughWeb(JSON.stringify(source));
  assert.equal(replay.status,200);
  const b = await replay.json();
  assert.equal(b.status,'replayed');
  assert.equal(b.result.revision,a.result.revision);
  assert.equal(b.result.snapshot_sha256,a.result.snapshot_sha256);
  const invalid = await readFile(resolve(root,'tests/fixtures/privattice/C10/commit-missing-provenance.json'));
  const rejected = await postCommitThroughWeb(invalid);
  assert.equal(rejected.status,422);
  assert.equal((await rejected.json()).result,null);
});

linuxOnly('C11 graph projection reads durable source only and binds exact digest', async () => {
  const snapshot=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C11/snapshot-cycle.json'),'utf8'));
  const post=body=>fetch(instance.webAddress+'/api/engine/v1/graph/projection',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const query={schema_version:1,tenant_id:snapshot.tenant_id,snapshot_id:snapshot.snapshot_id,snapshot_sha256:'sha256:'+'a'.repeat(64)};
  assert.equal((await post(query)).status,404);
  const response=await postCommitThroughWeb(JSON.stringify({schema_version:1,api_version:'v1',request_id:'c11-cycle-http',snapshot}));
  assert.equal(response.status,200);
  const receipt=(await response.json()).result;
  assert.equal((await post(query)).status,409);
  query.snapshot_sha256=receipt.snapshot_sha256;
  const result=await post(query);
  assert.equal(result.status,200);
  const a=await result.json();
  assert.equal(a.status,'complete');
  assert.equal(a.result.snapshot_revision,receipt.revision);
  assert.equal(a.result.snapshot_sha256,receipt.snapshot_sha256);
  assert.equal(a.result.vertex_count,4);
  assert.equal(a.result.edge_count,4);
  assert.equal(a.result.authoritative,false);
  assert.equal(a.result.authorization_decision,false);
  assert.ok(a.result.projection_bytes<=a.result.memory_budget_bytes);
  assert.deepEqual((await (await post(query)).json()).result,a.result);
  assert.equal((await post({...query,tenant_id:'tenant:other'})).status,404);
  assert.equal((await post({...query,extra:'unexpected'})).status,400);
});

linuxOnly('C12 local rebuild requires a fresh object-scoped ticket and rebuilds identical semantic hash', async () => {
  const snapshot=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C12/snapshot-positive.json'),'utf8'));
  const response=await postCommitThroughWeb(JSON.stringify({schema_version:1,api_version:'v1',request_id:'c12-http',snapshot}));
  assert.equal(response.status,200);
  const receipt=(await response.json()).result;
  const base={schema_version:1,tenant_id:snapshot.tenant_id,snapshot_id:snapshot.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};
  const post=(path,body,headers={})=>fetch(instance.webAddress+'/api/engine/v1/graph/'+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const initial=await post('projection',base);
  assert.equal(initial.status,200);
  const a=await initial.json();
  const request={...base,edge_set_hash:a.result.edge_set_hash,rebuild_ticket:a.rebuild_ticket};
  assert.equal((await post('rebuild',{...request,rebuild_ticket:''},{'x-user-id':'admin','x-tenant-id':base.tenant_id})).status,403);
  assert.equal((await post('rebuild',{...request,tenant_id:'tenant:other'})).status,403);
  assert.equal((await post('rebuild',{...request,provider_path:'/etc/passwd'})).status,400);
  assert.equal((await post('rebuild',request,{origin:'https://unrelated.example'})).status,403);
  const rebuilt=await post('rebuild',request);
  assert.equal(rebuilt.status,200);
  const b=await rebuilt.json();
  assert.deepEqual(b.result,a.result);
  assert.notEqual(b.rebuild_ticket,a.rebuild_ticket);
  assert.equal((await post('rebuild',request)).status,403);
  assert.equal((await post('rebuild',{...request,rebuild_ticket:b.rebuild_ticket,edge_set_hash:'sha256:'+'a'.repeat(64)})).status,403);
});

linuxOnly('C13 real local path endpoint returns deterministic bounded potential paths', async () => {
  const snapshot=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C13/snapshot-branching.json'),'utf8'));
  const commit=await postCommitThroughWeb(JSON.stringify({schema_version:1,api_version:'v1',request_id:'c13-http',snapshot}));
  assert.equal(commit.status,200);
  const receipt=(await commit.json()).result;
  const base={schema_version:1,tenant_id:snapshot.tenant_id,snapshot_id:snapshot.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};
  const post=(path,body)=>fetch(instance.webAddress+'/api/engine/v1/graph/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const projection=await post('projection',base);
  assert.equal(projection.status,200);
  const summary=(await projection.json()).result;
  const request={...base,edge_set_hash:summary.edge_set_hash,query:{source_entity_id:'principal:brancher',target_entity_id:'resource:branch-target',max_depth:6,max_paths:1,max_expanded_vertices:10000,deadline_ms:2000}};
  const response=await post('paths',request);assert.equal(response.status,200);
  const a=await response.json();assert.equal(a.status,'partial');assert.equal(a.result.truncation_reason,'PATH_LIMIT');
  assert.equal(a.result.authoritative_access_decision,false);
  assert.deepEqual(a.result.paths[0].relationship_ids,['membership:branch-a','grant:branch-a']);
  assert.deepEqual(await (await post('paths',request)).json(),a);
  assert.equal((await post('paths',{...request,tenant_id:'tenant:other'})).status,404);
  assert.equal((await post('paths',{...request,edge_set_hash:'sha256:'+'a'.repeat(64)})).status,409);
  assert.equal((await post('paths',{...request,query:{...request.query,max_depth:7}})).status,422);
});

linuxOnly('C14 real endpoint enforces expansion limit on 512-degree inventory', async () => {
  const snapshot=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C14/snapshot-branching.json'),'utf8'));
  const [member,grant]=snapshot.relationships;
  snapshot.snapshot_id='snapshot-c14-http';
  snapshot.relationships=[...Array.from({length:512},(_,i)=>({...member,id:'membership:stress-'+String(i).padStart(5,'0')})),grant];
  const commit=await postCommitThroughWeb(JSON.stringify({schema_version:1,api_version:'v1',request_id:'c14-http',snapshot}));
  assert.equal(commit.status,200);
  const receipt=(await commit.json()).result;
  const base={schema_version:1,tenant_id:snapshot.tenant_id,snapshot_id:snapshot.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};
  const post=(path,body)=>fetch(instance.webAddress+'/api/engine/v1/graph/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const projection=await post('projection',base);assert.equal(projection.status,200);
  const summary=(await projection.json()).result;assert.equal(summary.max_out_degree,512);
  const request={...base,edge_set_hash:summary.edge_set_hash,query:{source_entity_id:'principal:brancher',target_entity_id:'resource:branch-target',max_depth:6,max_paths:100,max_expanded_vertices:8,deadline_ms:2000}};
  const response=await post('paths',request);assert.equal(response.status,200);
  const result=(await response.json()).result;
  assert.equal(result.truncation_reason,'EXPANSION_LIMIT');assert.equal(result.expanded_vertices,8);assert.equal(result.paths.length,7);
  assert.equal(result.cycle_report_truncated,false);assert.equal(result.authoritative_access_decision,false);
});

linuxOnly('C15 real path response includes versioned explainable score and missing facts', async () => {
  const snapshot=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C15/snapshot-positive.json'),'utf8'));
  const commit=await postCommitThroughWeb(JSON.stringify({schema_version:1,api_version:'v1',request_id:'c15-http',snapshot}));
  assert.equal(commit.status,200);const receipt=(await commit.json()).result;
  const base={schema_version:1,tenant_id:snapshot.tenant_id,snapshot_id:snapshot.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};
  const post=(path,body)=>fetch(instance.webAddress+'/api/engine/v1/graph/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const projection=await post('projection',base);assert.equal(projection.status,200);
  const summary=(await projection.json()).result;
  const request={...base,edge_set_hash:summary.edge_set_hash,query:{source_entity_id:'principal:alice',target_entity_id:'resource:payroll',max_depth:6,max_paths:100,max_expanded_vertices:10000,deadline_ms:2000}};
  const response=await post('paths',request);assert.equal(response.status,200);
  const result=(await response.json()).result;
  assert.equal(result.ranking.weight_version,'privattice-risk-v1');assert.equal(result.ranking.coverage,'returned_paths');
  assert.equal(result.ranking.authorization_decision,false);assert.equal(result.ranking.entries.length,1);
  const score=result.ranking.entries[0].score;
  assert.equal(score.points,45);assert.equal(score.evidence_confidence_bps,9800);assert.equal(score.confidence_bps,6860);
  assert.equal(score.missing_facts.length,2);assert.equal(score.factors.reduce((a,f)=>a+f.points,0),score.points);
  assert.deepEqual((await (await post('paths',request)).json()).result.ranking,result.ranking);
});

linuxOnly('C16 actual repository conflict comparison preserves both assertions and explicit precedence', async () => {
  const seed=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C16/commit-conflicting.json'),'utf8'));
  const original=await postCommitThroughWeb(JSON.stringify(seed));assert.equal(original.status,200);
  const a=(await original.json()).result;
  const post=body=>fetch(instance.webAddress+'/api/engine/v1/inventory/resolve',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const request={schema_version:1,tenant_id:a.tenant_id,from:'group:finance',to:'resource:payroll',permission:'read',policy_version:'privattice-source-precedence-v1',source_precedence:['synthetic-iam'],snapshots:[{snapshot_id:a.snapshot_id,snapshot_sha256:a.snapshot_sha256}]};
  const response=await post(request);assert.equal(response.status,200);
  const tie=(await response.json()).result;assert.equal(tie.reason,'TOP_SOURCE_CONFLICT');assert.equal(tie.status,'unresolved');assert.equal(tie.evidence.length,2);assert.equal(tie.authorization_decision,false);
  assert.deepEqual((await (await post(request)).json()).result,tie);
  assert.equal((await post({...request,source_precedence:['synthetic-iam','missing']})).status,422);
  assert.equal((await post({...request,tenant_id:'tenant:other'})).status,404);
  assert.equal((await post({...request,snapshots:[{...request.snapshots[0],snapshot_sha256:'sha256:'+'a'.repeat(64)}]})).status,409);
  const secondary=structuredClone(seed);secondary.request_id='c16-http-secondary';secondary.snapshot.snapshot_id='snapshot-c16-http-secondary';secondary.snapshot.source.source_id='synthetic-secondary';secondary.snapshot.relationships=secondary.snapshot.relationships.filter(e=>e.effect==='deny');secondary.snapshot.relationships[0].provenance.source_id='synthetic-secondary';
  const second=await postCommitThroughWeb(JSON.stringify(secondary));assert.equal(second.status,200);const b=(await second.json()).result;
  const preferred=await post({...request,source_precedence:['synthetic-secondary','synthetic-iam'],snapshots:[...request.snapshots,{snapshot_id:b.snapshot_id,snapshot_sha256:b.snapshot_sha256}]});
  assert.equal(preferred.status,200);const result=(await preferred.json()).result;
  assert.equal(result.reason,'EXPLICIT_SOURCE_PRECEDENCE');assert.equal(result.preferred_effect,'deny');assert.equal(result.evidence.length,3);assert.equal(result.inventory_mutated,false);
});

linuxOnly('C17 actual local simulation removes only hypothetical edges and preserves source', async () => {
  const snapshot=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C17/snapshot-positive.json'),'utf8'));
  const commit=await postCommitThroughWeb(JSON.stringify({schema_version:1,api_version:'v1',request_id:'c17-http',snapshot}));
  assert.equal(commit.status,200);const receipt=(await commit.json()).result;
  const base={schema_version:1,tenant_id:receipt.tenant_id,snapshot_id:receipt.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};
  const post=(path,body)=>fetch(instance.webAddress+'/api/engine/v1/graph/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const p=await post('projection',base);assert.equal(p.status,200);const summary=(await p.json()).result;
  const q={...base,edge_set_hash:summary.edge_set_hash,source_entity_id:'principal:alice',removed_relationship_ids:['grant:finance-payroll-read'],max_depth:6,max_expanded_vertices:10000,deadline_ms:2000};
  const response=await post('simulate',q);assert.equal(response.status,200);const result=(await response.json()).result;
  assert.equal(result.status,'complete');assert.deepEqual(result.lost_reachable_targets,['resource:payroll']);assert.equal(result.authoritative_access_decision,false);assert.equal(result.source_snapshot_unchanged,true);
  assert.equal(result.projected_edge_set_hash,'sha256:dd68ba489597954ecb6f5145841aeffb95481dfcc5f5433659b3cb962e34ac5a');
  const partial=(await (await post('simulate',{...q,max_expanded_vertices:1})).json()).result;assert.equal(partial.status,'partial');assert.equal(partial.changed_targets_known,false);assert.deepEqual(partial.lost_reachable_targets,[]);
  assert.equal((await post('simulate',{...q,tenant_id:'tenant:other'})).status,404);
  assert.equal((await post('simulate',{...q,edge_set_hash:'sha256:'+'a'.repeat(64)})).status,409);
  assert.equal((await post('simulate',{...q,removed_relationship_ids:['missing:relationship']})).status,422);
  assert.equal((await post('simulate',{...q,apply:true})).status,400);
  const again=(await (await post('projection',base)).json()).result;assert.deepEqual(again,summary);
});

linuxOnly('C18 actual local diff distinguishes semantic and evidence changes', async () => {
 const seed=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C18/commit-conflicting.json'),'utf8'));
 const commit=await postCommitThroughWeb(JSON.stringify(seed));assert.equal(commit.status,200);const a=(await commit.json()).result;
 const next=structuredClone(seed);next.request_id='c18-http-change';next.snapshot.snapshot_id='snapshot-c18-http-change';next.snapshot.relationships[1].permission='write';next.snapshot.relationships[2].confidence.score=0.65;
 const second=await postCommitThroughWeb(JSON.stringify(next));assert.equal(second.status,200);const b=(await second.json()).result;
 const q={schema_version:1,tenant_id:a.tenant_id,before:{snapshot_id:a.snapshot_id,snapshot_sha256:a.snapshot_sha256},after:{snapshot_id:b.snapshot_id,snapshot_sha256:b.snapshot_sha256}};
 const post=body=>fetch(instance.webAddress+'/api/engine/v1/inventory/diff',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 const response=await post(q);assert.equal(response.status,200);const result=(await response.json()).result;
 assert.equal(result.added[0].edge.permission,'write');assert.equal(result.removed[0].edge.permission,'read');assert.equal(result.evidence_changed[0].edge.effect,'deny');assert.equal(result.unchanged,1);assert.equal(result.inventory_mutated,false);assert.equal(result.authorization_decision,false);
 assert.deepEqual((await (await post(q)).json()).result,result);
 assert.equal((await post({...q,tenant_id:'tenant:other'})).status,404);
 assert.equal((await post({...q,after:{...q.after,snapshot_sha256:'sha256:'+'a'.repeat(64)}})).status,409);
 assert.equal((await post({...q,apply:true})).status,400);
});

linuxOnly('C19 private engine and web proxy reject unauthorized access and preserve tenant scope', async () => {
 const dir=await mkdtemp(join(tmpdir(),'privattice-private-'));const dataDir=join(dir,'data');const policy=join(dir,'owner.json');
 const token=randomBytes(32).toString('hex');const policyValue={schema_version:1,tenant_id:'tenant:demo',token_sha256:createHash('sha256').update(token).digest('hex'),expires_at:new Date(Date.now()+3600000).toISOString()};
 await writeFile(policy,JSON.stringify(policyValue),{mode:0o600});
 const ports=new Set();let local;
 try{
  local=await startLocal({root,webPort:await freePort(ports),enginePort:await freePort(ports),dataDir,privateAuthFile:policy,stdio:'ignore'});
  assert.equal(local.engineMeta.privateProfile,true);
  const snapshot=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C19/snapshot-positive.json'),'utf8'));
  const post=(base,path,body,credential)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...(credential?{authorization:'Bearer '+credential}:{'x-owner':'owner','x-tenant-id':'tenant:demo'})},body:JSON.stringify(body)});
  const request={schema_version:1,api_version:'v1',request_id:'c19-http',snapshot};
  for(const [base,prefix] of [[local.webAddress,'/api/engine/v1'],[local.engineAddress,'/api/v1']]){
   for(const route of ['/snapshots','/contracts/validate','/graph/projection','/graph/rebuild','/graph/paths','/graph/simulate','/inventory/resolve','/inventory/diff'])assert.equal((await post(base,prefix+route,request)).status,401,route);
   assert.equal((await post(base,prefix+'/snapshots',request,'0'.repeat(64))).status,401);
  }
  const prefix='/api/engine/v1';
  const historyRequest={schema_version:1,tenant_id:'tenant:demo',before_revision:0,limit:5};
  assert.equal((await post(local.webAddress,prefix+'/inventory/history',historyRequest)).status,401);
  assert.equal((await post(local.engineAddress,'/api/v1/inventory/history',historyRequest)).status,401);
  assert.equal((await post(local.webAddress,prefix+'/inventory/history',{...historyRequest,tenant_id:'tenant:other'},token)).status,403);
  assert.equal((await post(local.webAddress,prefix+'/inventory/history',historyRequest,token)).status,200);
  const session=await fetch(local.webAddress+prefix+'/auth/session',{headers:{authorization:'Bearer '+token}});
  assert.equal(session.status,200);assert.equal((await session.json()).authenticated,true);
  const commit=await post(local.webAddress,prefix+'/snapshots',request,token);assert.equal(commit.status,200);const receipt=(await commit.json()).result;
  const base={schema_version:1,tenant_id:receipt.tenant_id,snapshot_id:receipt.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};
  const projection=await post(local.webAddress,prefix+'/graph/projection',base,token);assert.equal(projection.status,200);const summary=(await projection.json()).result;
  const q={...base,edge_set_hash:summary.edge_set_hash,query:{source_entity_id:'principal:alice',target_entity_id:'resource:payroll',max_depth:6,max_paths:100,max_expanded_vertices:10000,deadline_ms:2000}};
  assert.equal((await post(local.webAddress,prefix+'/export/analysis',q)).status,401);
  assert.equal((await post(local.engineAddress,'/api/v1/export/analysis',q)).status,401);
  assert.equal((await post(local.webAddress,prefix+'/export/analysis',{...q,tenant_id:'tenant:other'},token)).status,403);
  assert.equal((await post(local.webAddress,prefix+'/export/redacted',q)).status,401);
  assert.equal((await post(local.engineAddress,'/api/v1/export/redacted',q)).status,401);
  assert.equal((await post(local.webAddress,prefix+'/export/redacted',{...q,tenant_id:'tenant:other'},token)).status,403);
  const redacted=await post(local.webAddress,prefix+'/export/redacted',q,token);assert.equal(redacted.status,200);const redactedBundle=(await redacted.json()).result;
  assert.equal(redactedBundle.payload_sha256,'sha256:'+createHash('sha256').update(redactedBundle.payload_json).digest('hex'));
  assert.equal(redactedBundle.payload_json.includes(receipt.snapshot_sha256),false);assert.equal(redactedBundle.payload_json.includes('principal:alice'),false);
  const exported=await post(local.webAddress,prefix+'/export/analysis',q,token);assert.equal(exported.status,200);const exportBundle=(await exported.json()).result;
  assert.equal(JSON.parse(exportBundle.payload_json).analysis.snapshot_sha256,receipt.snapshot_sha256);
  const paths=await post(local.webAddress,prefix+'/graph/paths',q,token);assert.equal(paths.status,200);const found=(await paths.json()).result;assert.equal(found.paths.length,1);assert.equal(found.authoritative_access_decision,false);
  assert.equal((await post(local.webAddress,prefix+'/graph/paths',{...q,tenant_id:'tenant:other'},token)).status,403);
  assert.equal((await post(local.webAddress,prefix+'/graph/paths',{...q,query:{...q.query,max_depth:7}},token)).status,422);
  const partial=(await (await post(local.webAddress,prefix+'/graph/paths',{...q,query:{...q.query,max_expanded_vertices:1}},token)).json()).result;assert.equal(partial.truncation_reason,'EXPANSION_LIMIT');
  // Equivalent reordered source yields identical path and ranking evidence.
  const reordered=structuredClone(request);reordered.request_id='c19-reorder';reordered.snapshot.snapshot_id='snapshot-c19-reordered';reordered.snapshot.entities.reverse();reordered.snapshot.relationships.reverse();
  const save=async req=>{const response=await post(local.webAddress,prefix+'/snapshots',req,token);assert.equal(response.status,200);return (await response.json()).result;};
  const pathsFor=async (receipt,query)=>{const scope={schema_version:1,tenant_id:receipt.tenant_id,snapshot_id:receipt.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};const p=await post(local.webAddress,prefix+'/graph/projection',scope,token);assert.equal(p.status,200);const projection=(await p.json()).result;const response=await post(local.webAddress,prefix+'/graph/paths',{...scope,edge_set_hash:projection.edge_set_hash,query},token);assert.equal(response.status,200);return (await response.json()).result;};
  const reorderResult=await pathsFor(await save(reordered),q.query);assert.deepEqual(reorderResult.paths,found.paths);assert.deepEqual(reorderResult.ranking,found.ranking);
  const changedSnapshot=structuredClone(request);changedSnapshot.request_id='c19-changed-grant';changedSnapshot.snapshot.snapshot_id='snapshot-c19-changed-grant';changedSnapshot.snapshot.relationships[1].effect='deny';
  const denied=await pathsFor(await save(changedSnapshot),q.query);assert.equal(denied.paths.length,0);assert.notEqual(denied.edge_set_hash,found.edge_set_hash);
  const cyclic=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C19/snapshot-cycle.json'),'utf8'));
  const cycle=await pathsFor(await save({schema_version:1,api_version:'v1',request_id:'c19-cycle',snapshot:cyclic}),{...q.query,source_entity_id:'group:cycle-a',target_entity_id:'resource:cycle-report'});
  assert.equal(cycle.status,'complete');assert.equal(cycle.paths.length,1);assert.equal(cycle.cycle_edges_ignored_for_revisit.length,1);
  const branching=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C19/snapshot-branching.json'),'utf8'));
  const branch=await pathsFor(await save({schema_version:1,api_version:'v1',request_id:'c19-branch',snapshot:branching}),{...q.query,source_entity_id:'principal:brancher',target_entity_id:'resource:branch-target',max_paths:1});
  assert.equal(branch.status,'partial');assert.equal(branch.truncation_reason,'PATH_LIMIT');assert.equal(branch.ranking.coverage,'partial_returned_paths');
  const other=structuredClone(request);other.request_id='c19-cross';other.snapshot.tenant_id='tenant:other';for(const e of [...other.snapshot.entities,...other.snapshot.relationships])e.tenant_id='tenant:other';
  assert.equal((await post(local.webAddress,prefix+'/snapshots',other,token)).status,403);
  const manifest=await readFile(join(dataDir,'manifest.json'));
  const changed={...policyValue,token_sha256:createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex')};
  const replacement=policy+'.new';await writeFile(replacement,JSON.stringify(changed),{mode:0o600});await rename(replacement,policy);
  assert.equal((await post(local.webAddress,prefix+'/graph/paths',q,token)).status,401);
  assert.deepEqual(await readFile(join(dataDir,'manifest.json')),manifest);
  await local.stop();local=undefined;
  await assert.rejects(startLocal({root,webPort:await freePort(ports),enginePort:await freePort(ports),dataDir,stdio:'ignore'}),/exited|private/i);
 }finally{await local?.stop();await rm(dir,{recursive:true,force:true});}
});

linuxOnly('C20 actual durable import history exposes source age inputs and rejects invalid imports',async()=>{
 const seed=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C20/commit-positive.json'),'utf8'));seed.request_id='c20-http';
 const commit=await postCommitThroughWeb(JSON.stringify(seed));assert.equal(commit.status,200);
 const q={schema_version:1,tenant_id:seed.snapshot.tenant_id,before_revision:0,limit:5};
 const history=async body=>fetch(instance.webAddress+'/api/engine/v1/inventory/history',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 const response=await history(q);assert.equal(response.status,200);const page=(await response.json()).result;
 assert.equal(page.entries[0].operation_id,'c20-http');assert.equal(page.entries[0].source_id,seed.snapshot.source.source_id);assert.equal(page.entries[0].observed_at,seed.snapshot.observed_at);assert.equal(page.failed_attempts_persisted,false);
 const malformed=await postCommitThroughWeb('{');assert.equal(malformed.status,400);
 const unsupported=structuredClone(seed);unsupported.request_id='c20-invalid';unsupported.snapshot.schema_version=999;assert.equal((await postCommitThroughWeb(JSON.stringify(unsupported))).status,422);
 const unknown=await readFile(resolve(root,'tests/fixtures/privattice/C20/commit-unknown-field.json'),'utf8');assert.equal((await postCommitThroughWeb(unknown)).status,400);
 assert.deepEqual((await (await history(q)).json()).result,page);
 assert.equal((await history({...q,limit:6})).status,422);
 assert.equal((await history({...q,path:'../../private'})).status,400);
});

linuxOnly('C23 report binds exact durable receipt, query and rules',async()=>{
 const seed=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C23/snapshot-positive.json'),'utf8'));
 const response=await postCommitThroughWeb(JSON.stringify({schema_version:1,api_version:'v1',request_id:'c23-http',snapshot:seed}));assert.equal(response.status,200);const c=(await response.json()).result;
 const scope={schema_version:1,tenant_id:c.tenant_id,snapshot_id:c.snapshot_id,snapshot_sha256:c.snapshot_sha256,edge_set_hash:'sha256:a33e36f6dad16624a62ada7dec0314c1fa8297923f78b16894ca5ab96b13275d'};
 const q={...scope,query:{source_entity_id:'principal:alice',target_entity_id:'resource:payroll',max_depth:6,max_paths:100,max_expanded_vertices:10000,deadline_ms:2000}};
 const send=body=>fetch(instance.webAddress+'/api/engine/v1/export/analysis',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 const res=await send(q);assert.equal(res.status,200);const b=(await res.json()).result;
 assert.equal(b.payload_sha256,'sha256:'+createHash('sha256').update(b.payload_json).digest('hex'));const p=JSON.parse(b.payload_json);
 assert.deepEqual(p.query,q.query);assert.equal(p.analysis.snapshot_sha256,c.snapshot_sha256);assert.equal(p.rules.risk_weight_version,'privattice-risk-v1');assert.equal(p.analysis.paths.length,1);assert.equal(p.assertions.length,2);
 assert.equal((await send({...q,query:{...q.query,max_depth:7}})).status,422);assert.equal((await send({...q,snapshot_sha256:'sha256:'+'a'.repeat(64)})).status,409);
 assert.equal((await send({...q,paths:[]})).status,400);
});

linuxOnly('C24 offline retention requires exact plan and invalidates real graph/report/replay after restart',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'privattice-c24-cli-'));const data=join(dir,'data');const ports=new Set();let local;
 const start=async()=>startLocal({root,dataDir:data,webPort:await freePort(ports),enginePort:await freePort(ports),stdio:'ignore'});
 try{
  local=await start();
  const req=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C24/commit-positive.json'),'utf8'));req.request_id='c24-cli';
  const post=(path,body)=>fetch(local.webAddress+'/api/engine/v1'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const c=await post('/snapshots',req);assert.equal(c.status,200);const receipt=(await c.json()).result;
  const scope={schema_version:1,tenant_id:receipt.tenant_id,snapshot_id:receipt.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};
  const projection=await post('/graph/projection',scope);assert.equal(projection.status,200);const projected=await projection.json();
  const cutoff=new Date(Date.now()+0).toISOString().replace(/\.000Z$/,'Z').replace(/(\.\d*?[1-9])0+Z$/,'$1Z');
  const cli=(mode,confirmation)=>spawnSync(resolve(root,'dist/engine/privattice'),['--data-dir',data,'--retention',mode,'--retention-tenant',req.snapshot.tenant_id,'--retention-before',cutoff,...(confirmation?['--retention-confirm',confirmation]:[])],{encoding:'utf8',timeout:10000});
  assert.notEqual(cli('plan').status,0,'active store must exclude maintenance');
  await local.stop();local=undefined;
  const planned=cli('plan');assert.equal(planned.status,0,planned.stderr);const plan=JSON.parse(planned.stdout);assert.equal(plan.entries.length,1);assert.equal(plan.entries[0].sha256,receipt.snapshot_sha256);
  assert.notEqual(cli('apply','sha256:'+'0'.repeat(64)).status,0);
  const applied=cli('apply',plan.plan_sha256);assert.equal(applied.status,0,applied.stderr);assert.equal(JSON.parse(applied.stdout).objects_removed,1);
  const repeated=cli('plan');assert.equal(repeated.status,0,repeated.stderr);assert.equal(JSON.parse(repeated.stdout).entries.length,0);
  local=await start();
  assert.equal((await post('/graph/projection',scope)).status,404);
  const q={...scope,edge_set_hash:projected.result.edge_set_hash,query:{source_entity_id:'principal:alice',target_entity_id:'resource:payroll',max_depth:6,max_paths:100,max_expanded_vertices:10000,deadline_ms:2000}};
  assert.equal((await post('/graph/paths',q)).status,404);assert.equal((await post('/export/analysis',q)).status,404);
  const replay=await post('/snapshots',req);assert.equal(replay.status,409);assert.equal((await replay.json()).errors[0].code,'SNAPSHOT_EXPIRED');
  const h=await post('/inventory/history',{schema_version:1,tenant_id:req.snapshot.tenant_id,before_revision:0,limit:5});assert.equal(h.status,200);assert.equal((await h.json()).result.entries.length,0);
 }finally{await local?.stop();await rm(dir,{recursive:true,force:true});}
});

linuxOnly('C27 private surface matrix denies missing forged expired rotated and widened authority',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'privattice-c27-security-'));const data=join(dir,'data');const policy=join(dir,'owner.json');const ports=new Set();let local;
 const token=randomBytes(32).toString('hex');const rotated=randomBytes(32).toString('hex');
 const policyFor=(credential,expires=Date.now()+3600000,tenant='tenant:demo')=>({schema_version:1,tenant_id:tenant,token_sha256:createHash('sha256').update(credential).digest('hex'),expires_at:new Date(expires).toISOString()});
 const replace=async(value)=>{await writeFile(policy+'.new',JSON.stringify(value),{mode:0o600});await rename(policy+'.new',policy);};
 try{
  await replace(policyFor(token));local=await startLocal({root,dataDir:data,privateAuthFile:policy,webPort:await freePort(ports),enginePort:await freePort(ports),stdio:'ignore'});
  const snapshot=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C27/snapshot-positive.json'),'utf8'));
  snapshot.entities[0].display_name='<script>globalThis.c27Sentinel=true</script>';
  const commit={schema_version:1,api_version:'v1',request_id:'c27-commit',snapshot};
  const send=(base,prefix,path,body,credential,extra={})=>fetch(base+prefix+path,{method:'POST',headers:{'content-type':'application/json',...(credential?{authorization:'Bearer '+credential}:{}),...extra},body:JSON.stringify(body)});
  const web=(path,body,credential=token,extra={})=>send(local.webAddress,'/api/engine/v1',path,body,credential,extra);
  const c=await web('/snapshots',commit);assert.equal(c.status,200);const receipt=(await c.json()).result;
  const scope={schema_version:1,tenant_id:receipt.tenant_id,snapshot_id:receipt.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};
  const p=await web('/graph/projection',scope);assert.equal(p.status,200);const projection=await p.json();
  const ref={snapshot_id:scope.snapshot_id,snapshot_sha256:scope.snapshot_sha256};
  const q={...scope,edge_set_hash:projection.result.edge_set_hash,query:{source_entity_id:'principal:alice',target_entity_id:'resource:payroll',max_depth:6,max_paths:100,max_expanded_vertices:10000,deadline_ms:2000}};
  const rebuild={...scope,edge_set_hash:q.edge_set_hash,rebuild_ticket:projection.rebuild_ticket};
  const validation={schema_version:1,api_version:'v1',request_id:'c27-validate',operation:'validate_inventory_snapshot',snapshot};
  const matrix=[
   ['/contracts/validate',validation],['/snapshots',commit],['/graph/projection',scope],['/graph/rebuild',rebuild],['/graph/paths',q],
   ['/graph/simulate',{...scope,edge_set_hash:q.edge_set_hash,source_entity_id:'principal:alice',removed_relationship_ids:['grant:finance-payroll-read'],max_depth:6,max_expanded_vertices:10000,deadline_ms:2000}],
   ['/inventory/resolve',{schema_version:1,tenant_id:scope.tenant_id,from:'group:finance',to:'resource:payroll',permission:'read',policy_version:'privattice-source-precedence-v1',source_precedence:[snapshot.source.source_id],snapshots:[ref]}],
   ['/inventory/diff',{schema_version:1,tenant_id:scope.tenant_id,before:ref,after:ref}],
   ['/inventory/history',{schema_version:1,tenant_id:scope.tenant_id,before_revision:0,limit:5}],
   ['/export/analysis',q],['/export/redacted',q]
  ];
  const original=await readFile(join(data,'manifest.json'));
  for(const [base,prefix] of [[local.webAddress,'/api/engine/v1'],[local.engineAddress,'/api/v1']]){
   for(const [route,body] of matrix){
    assert.equal((await send(base,prefix,route,body,undefined,{'x-owner':'owner','x-tenant-id':'tenant:demo','x-forwarded-user':'owner'})).status,401,route+' missing');
    assert.equal((await send(base,prefix,route,body,'0'.repeat(64))).status,401,route+' wrong');
    assert.equal((await send(base,prefix,route,body,token,{origin:'https://untrusted.invalid'})).status,403,route+' origin');
    const other=structuredClone(body);
    if(other.snapshot){other.snapshot.tenant_id='tenant:other';for(const e of [...other.snapshot.entities,...other.snapshot.relationships])e.tenant_id='tenant:other';}
    else other.tenant_id='tenant:other';
    assert.equal((await send(base,prefix,route,other,token)).status,403,route+' scope');
   }
   assert.equal((await fetch(base+prefix+'/auth/session',{headers:{'x-owner':'owner'}})).status,401);
  }
  for(const [route,body] of matrix){
   if(route==='/graph/rebuild')continue;
   const response=await web(route,{...body,provider_path:'../../outside'});assert.ok(response.status>=400,route+' unexpected field');
  }
  // A valid ticket is not a credential, not cross-scope, and is single use.
  assert.equal((await web('/graph/rebuild',rebuild)).status,200);
  assert.equal((await web('/graph/rebuild',rebuild)).status,403);
  assert.equal((await web('/graph/projection',{...scope,snapshot_id:'missing:c27'})).status,404);
  assert.equal((await web('/graph/projection',{...scope,snapshot_sha256:'sha256:'+'0'.repeat(64)})).status,409);
  assert.equal((await web('/graph/projection',{...scope,snapshot_id:'../outside'})).status,400);
  assert.equal((await web('/graph/paths',{...q,query:{...q.query,max_paths:101}})).status,422);
  // Raw private commit replay remains idempotent, not a new write.
  const replay=await web('/snapshots',commit);assert.equal(replay.status,200);assert.equal((await replay.json()).result.replayed,true);
  await replace(policyFor(token,Date.now()-1000));
  for(const [route,body] of matrix)assert.equal((await web(route,body)).status,401,route+' expiry');
  await replace(policyFor(rotated));
  for(const [route,body] of matrix)assert.equal((await web(route,body)).status,401,route+' rotated replay');
  assert.equal((await web('/graph/paths',q,rotated)).status,200);
  await chmod(policy,0o644);
  for(const [route,body] of matrix)assert.equal((await web(route,body,rotated)).status,503,route+' widened policy');
  await chmod(policy,0o600);await replace(policyFor(rotated,Date.now()+3600000,'tenant:other'));
  assert.equal((await web('/snapshots',commit,rotated)).status,503);
  await replace(policyFor(rotated));await rename(policy,policy+'.saved');await symlink(policy+'.saved',policy);
  assert.equal((await web('/export/analysis',q,rotated)).status,503);
  await rm(policy);assert.equal((await web('/snapshots',commit,rotated)).status,503);
  assert.deepEqual(await readFile(join(data,'manifest.json')),original);
  await local.stop();local=undefined;
  await assert.rejects(startLocal({root,dataDir:data,webPort:await freePort(ports),enginePort:await freePort(ports),stdio:'ignore'}),/exited|private/i);
 }finally{await local?.stop();await rm(dir,{recursive:true,force:true});}
});
