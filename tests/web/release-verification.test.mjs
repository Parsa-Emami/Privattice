import test from 'node:test';
import assert from 'node:assert/strict';
import {canonicalManifest,artifacts} from '../../scripts/verify-release.mjs';
test('C35 canonical release manifest rejects unknown fields, path injection, duplicate names and unsafe revisions',()=>{
 const m={schema_version:1,project:'Privattice',channel:'candidate',platform:'linux/amd64',source_commit:'a'.repeat(40),source_tree:'b'.repeat(40),revision:2,issued_at:100,expires_at:200,key_sha256:'c'.repeat(64),artifacts:artifacts.map(name=>({name,bytes:1,sha256:'d'.repeat(64)}))};
 assert.deepEqual(JSON.parse(canonicalManifest(m)),m);
 for(const bad of [{...m,extra:true},{...m,revision:0},{...m,revision:Number.MAX_SAFE_INTEGER+1},{...m,expires_at:100},{...m,artifacts:[...m.artifacts.slice(0,3),m.artifacts[0]]},{...m,artifacts:m.artifacts.map((x,i)=>i?x:{...x,name:'../outside'})}])assert.throws(()=>canonicalManifest(bad));
});
