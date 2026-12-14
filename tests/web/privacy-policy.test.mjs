import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url));
test('C38 policy is discoverable and preserves bounded local privacy promises',async()=>{
 const paths=['docs/release/SERVICE_POLICY.md','docs/release/MAINTENANCE.md'];
 const docs=await Promise.all(paths.map(p=>readFile(resolve(root,p),'utf8')));
 for(let i=0;i<paths.length;i++)for(const match of docs[i].matchAll(/\]\(([^)\s]+)\)/g)){
  const target=match[1].split('#')[0];if(!target||/^[a-z]+:\/\//i.test(target))continue;
  await access(resolve(root,dirname(paths[i]),target));
 }
 for(const term of ['Local-demo','Local-private','PRIVATTICE_DATA_DIR','XDG_DATA_HOME','manifest.json','retention.json','256 MiB','10,000 snapshots','10,000 operations','8 MiB manifest','not secure erasure','not yet certified','No availability','never authoritative'])assert.ok(docs[0].includes(term),term);
 const pins=JSON.parse(await readFile(resolve(root,'docs/engineering/toolchain-lock.json'),'utf8'));
 for(const version of [pins.runtimes.node.version,pins.runtimes.node.npm_version,pins.runtimes.go.version])assert.ok(docs[1].includes(version),version);
 for(const term of ['No automatic downgrade','No publication without maintainer authorization','test-only keys are not production trust','unknown or restricted required component'])assert.ok(docs[1].includes(term),term);
 for(const p of ['README.md','docs/release/USER_GUIDE.md']){
  const text=await readFile(resolve(root,p),'utf8');for(const name of ['SERVICE_POLICY.md','MAINTENANCE.md'])assert.ok(text.includes(name),p+' '+name);
 }
});
