import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const read=path=>readFile(new URL('../../'+path,import.meta.url));
const load=async path=>JSON.parse(await read(path));
test('C36 guide-only contract retains historical scenario and pins synthetic inputs',async()=>{
 const scenario=await load('tests/scenarios/clone-to-value.json');
 const plan=scenario.c36_acceptance;
 assert.equal(scenario.claims_engine_passed,false);
 assert.equal(plan.status,'not_executed_in_plan');
 assert.deepEqual(plan.required_providers,[]);
 assert.equal(plan.steps.at(-1),'restart');
 const manifest=await load(plan.fixture_manifest);
 assert.equal(manifest.provenance.license,'Apache-2.0');
 assert.equal(manifest.provenance.contains_real_customer_data,false);
 assert.equal(manifest.fixtures.length,9);
 for(const f of manifest.fixtures){
   assert.ok(f.path.startsWith('tests/fixtures/privattice/C36/'));
   const actual=await read(f.path);assert.deepEqual(actual,await read(f.derived_from));
   assert.equal('sha256:'+createHash('sha256').update(actual).digest('hex'),f.sha256);
 }
 const guide=(await read(plan.guide)).toString('utf8');
 for(const s of ['npm run setup','npm run doctor','npm start','Choose JSON file','Download redacted JSON report','Load import history'])assert.ok(guide.includes(s),s);
 const evidence=await load(plan.evidence);
 assert.equal(evidence.commit_id,'C36');
 if(evidence.passed){assert.equal(evidence.status,'verified');assert.ok(evidence.source_identity);assert.equal(evidence.observations?.browser?.restart_verified,true);}
 else assert.ok(['dependency_blocked','blocked','in_progress'].includes(evidence.status));
});
