import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateRepository, validateResourceDescriptor, validateResourceLock, verifyDigest, strictSecurityBlocked } from '../../scripts/verify-resources.mjs';
const root=new URL('../../',import.meta.url),readJson=async path=>JSON.parse(await readFile(new URL(path,root),'utf8'));
test('C02 validates exact runtime pins, npm inventory, source-build routes and fixture hashes',async()=>{
 const r=await validateRepository();assert.deepEqual(r.errors,[]);assert.equal(r.packageCount,70);assert.equal(r.lock.runtimes.go.version,'1.27.5');assert.equal(r.lock.runtimes.node.version,(await readFile(new URL('.nvmrc',root),'utf8')).trim());assert.equal(strictSecurityBlocked(r.lock),r.lock.security_freshness.blocking);if(r.lock.security_freshness.blocking)assert.ok(r.warnings.some(x=>x.includes('security release')));else assert.equal(r.warnings.length,0);
 assert.ok(r.lock.runtimes.go.bootstrap.commands.some(x=>x.includes('sha256sum --check')));
 assert.ok(r.lock.runtimes.go.source.commands.some(x=>x.includes('sha256sum --check')));
 assert.ok(r.lock.runtimes.node.source.commands.some(x=>x.includes('sha256sum --check')));
});
test('strict security gate follows explicit lock state, including patched and pending fixtures',async()=>{
 const r=await validateRepository(),pending=structuredClone(r.lock),patched=structuredClone(r.lock);
 pending.security_freshness.blocking=true;patched.security_freshness.blocking=false;
 assert.equal(strictSecurityBlocked(pending),true);assert.equal(strictSecurityBlocked(patched),false);
 assert.equal(strictSecurityBlocked(r.lock),r.lock.security_freshness.blocking);
});
test('resource CI fails closed after independent artifact probes when security acceptance is blocked',async()=>{
 const workflow=await readFile(new URL('.github/workflows/resources.yml',root),'utf8');
 assert.ok(workflow.includes('group: resources-${{ github.event.pull_request.head.ref || github.ref_name }}'));
 const discovery=workflow.indexOf('- name: Detect published Node.js 24 security patch and verify signed checksums');
 const gate=workflow.indexOf('- name: Record strict security acceptance result');
 const probe=workflow.indexOf('- name: Probe installed Node, npm and Go versions and re-check artifact bytes');
 const enforcement=workflow.indexOf('- name: Enforce C02 security acceptance gate');
 assert.ok(discovery>=0&&gate>discovery&&probe>gate&&enforcement>probe);
 assert.ok(workflow.includes('echo "result=update-required"'));
 assert.ok(workflow.includes('echo "result=blocked"'));
 assert.ok(workflow.includes('STRICT_SECURITY_RESULT: ${{ steps.security-gate.outputs.result }}'));
 assert.ok(workflow.includes('echo "::error::C02 remains blocked'));
 assert.ok(workflow.includes('exit 2'));
 assert.ok(workflow.includes('exit 3'));
 assert.doesNotMatch(workflow,/::warning::.*C02 remains blocked/);
});
test('floating image tags and unsupported required resources are rejected',async()=>{
 const f=await readJson('tests/fixtures/privattice/C02/resource-floating-image.json'),u=await readJson('tests/fixtures/privattice/C02/resource-unsupported-required.json');
 assert.ok(validateResourceDescriptor(f).some(x=>x.includes('immutable @sha256 digest')));assert.ok(validateResourceDescriptor(u).some(x=>x.includes('unsupported required resource')));
});
test('missing official source and license metadata are rejected',async()=>{
 const l=await readJson('tests/fixtures/privattice/C02/resource-missing-license.json'),s=await readJson('tests/fixtures/privattice/C02/resource-missing-source.json');
 assert.ok(validateResourceDescriptor(l).some(x=>x.includes('SPDX license')));assert.ok(validateResourceDescriptor(s).some(x=>x.includes('official HTTPS source URL')));
});
test('artifact checksum mismatches fail closed',async()=>{
 const m=await readJson('tests/fixtures/privattice/C02/resource-checksum-mismatch.json');assert.ok(validateResourceDescriptor(m).some(x=>x.includes('checksum does not match')));
 const bytes=Buffer.from('privattice-resource-fixture'),actual=verifyDigest(bytes,'0'.repeat(64)).actual;assert.equal(verifyDigest(bytes,'0'.repeat(64)).valid,false);assert.equal(verifyDigest(bytes,actual).valid,true);
});
test('optional report importer is explicitly not selected and cannot become a paid/cloud prerequisite',async()=>{
 const o=await readJson('tests/fixtures/privattice/C02/resource-optional-report-importer.json');assert.deepEqual(validateResourceDescriptor(o),[]);const p=structuredClone(o);p.paid_or_cloud_required=true;assert.ok(validateResourceDescriptor(p).some(x=>x.includes('paid/cloud prerequisites')));
});
test('resource lock rejects missing toolchain licenses, floating versions and inconsistent npm metadata',async()=>{
 const r=await validateRepository(),p=await readJson('package.json'),pl=await readJson('package-lock.json'),l=structuredClone(r.lock);delete l.runtimes.go.license;
 assert.ok(validateResourceLock(l,p,pl).errors.some(x=>x.includes('BSD-3-Clause')));const f=structuredClone(r.lock);f.runtimes.go.version='latest';assert.ok(validateResourceLock(f,p,pl).errors.some(x=>x.includes('Go runtime pin')));
 const bad=structuredClone(pl);bad.packages['node_modules/react'].integrity='';assert.ok(validateResourceLock(r.lock,p,bad).errors.some(x=>x.includes('SHA-512 integrity')));
});
