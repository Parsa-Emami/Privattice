import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const root=fileURLToPath(new URL('../../',import.meta.url));
const paths=['README.md','SECURITY.md','OPEN_SOURCE.md','CONTRIBUTING.md','docs/engineering/CLONE_TO_RUN.md','docs/release/USER_GUIDE.md'];
test('C34 public guide local links, fixture hashes and pinned prerequisites stay valid',async()=>{
 const pkg=JSON.parse(await readFile(resolve(root,'package.json'),'utf8'));const lock=JSON.parse(await readFile(resolve(root,'docs/engineering/toolchain-lock.json'),'utf8'));
 const guide=await readFile(resolve(root,paths[5]),'utf8');assert.ok(guide.includes(lock.runtimes.node.version));assert.ok(guide.includes(lock.runtimes.go.version));assert.ok(guide.includes(lock.runtimes.node.npm_version));
 for(const path of paths){const s=await readFile(resolve(root,path),'utf8');for(const match of s.matchAll(/\]\(([^)\s]+)\)/g)){const target=match[1].split('#')[0];if(!target||/^[a-z]+:\/\//i.test(target))continue;await access(resolve(root,dirname(path),target));}}
 for(const match of guide.matchAll(/npm run ([\w:-]+)/g))assert.ok(pkg.scripts[match[1]],'Unknown documented command '+match[1]);
 const manifest=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C34/manifest.json'),'utf8'));assert.equal(manifest.provenance.license,'Apache-2.0');assert.equal(manifest.provenance.contains_real_customer_data,false);assert.equal(manifest.fixtures.length,9);
 for(const f of manifest.fixtures){assert.equal(f.license,'Apache-2.0');const b=await readFile(resolve(root,f.path));assert.equal('sha256:'+createHash('sha256').update(b).digest('hex'),f.sha256);}
 const security=await readFile(resolve(root,'SECURITY.md'),'utf8');assert.ok(security.includes('could not confirm'));assert.ok(security.includes('release blocker'));assert.ok(security.includes('/security/advisories/new'));assert.ok(!security.includes('@example.com'));
});
