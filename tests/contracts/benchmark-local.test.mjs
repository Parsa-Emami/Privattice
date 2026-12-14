import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {generateSnapshot,validateScenario} from '../../scripts/benchmark-local.mjs';
import {validateLaunchConfig} from '../../scripts/start-local.mjs';
test('C28 scenario and synthetic workload generator are bounded and deterministic',async()=>{
 const s=validateScenario(JSON.parse(await readFile(new URL('../scenarios/target-workload.json',import.meta.url),'utf8')));
 for(const w of s.workloads){const a=generateSnapshot(w.vertices,w.relationships,'c28-'+w.id);assert.deepEqual(a,generateSnapshot(w.vertices,w.relationships,'c28-'+w.id));assert.equal(a.entities.length,w.vertices);assert.equal(a.relationships.length,w.relationships);assert.equal(new Set(a.entities.map(e=>e.id)).size,w.vertices);assert.equal(new Set(a.relationships.map(e=>e.id)).size,w.relationships);const ids=new Set(a.entities.map(e=>e.id));for(const e of a.relationships){assert.ok(ids.has(e.from)&&ids.has(e.to));assert.equal(e.tenant_id,a.tenant_id);assert.ok(e.provenance.record_ref);}assert.ok(Buffer.byteLength(JSON.stringify(a))<15*1024*1024);}
 assert.throws(()=>generateSnapshot(10002,10,'invalid'));assert.throws(()=>generateSnapshot(10,50001,'invalid'));assert.throws(()=>validateScenario({...s,repetitions:0}));assert.throws(()=>validateScenario({...s,required_providers:['unavailable']}));
 assert.throws(()=>validateLaunchConfig({schema_version:1,bind_address:'127.0.0.1',web_port:4001,engine_port:4002,required_providers:['unavailable']}),/provider/i);
});
