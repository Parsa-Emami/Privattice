import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ADVISORY_URL, RELEASE_KEYS_COMMIT, compareVersions, parseAdvisoryNode24Version, parseChecksumManifest, discoverNodeSecurityRelease, buildNodePinUpdates } from '../../scripts/update-node-security-pin.mjs';
const root=new URL('../../',import.meta.url),read=async path=>readFile(new URL(path,root),'utf8');
const hashA='a'.repeat(64),hashB='b'.repeat(64);
test('advisory parser accepts only a newer exact Node 24 release',()=>{
 assert.equal(parseAdvisoryNode24Version('<a href=\"/en/blog/release/v24.23.1\">Node.js v24.23.1 (LTS)</a>','24.23.0'),'24.23.1');
 assert.equal(parseAdvisoryNode24Version('Node.js v24.23.1 is mentioned in plain text but is not linked as an official release','24.23.0'),null);
 assert.equal(parseAdvisoryNode24Version('Node.js v24.23.0 (LTS)','24.23.0'),null);
 assert.equal(parseAdvisoryNode24Version('Node.js v26.14.0 (LTS)','24.23.0'),null);
 assert.equal(parseAdvisoryNode24Version('The project will release new versions of 26.x, 24.x and 22.x','24.23.0'),null);
 assert.equal(compareVersions('24.23.10','24.23.9')>0,true);
});
test('checksum parser rejects empty and duplicate manifests',()=>{
 assert.deepEqual([...parseChecksumManifest(hashA+'  node-v24.23.1-linux-x64.tar.xz\n'+hashB+'  node-v24.23.1.tar.gz').keys()],['node-v24.23.1-linux-x64.tar.xz','node-v24.23.1.tar.gz']);
 assert.throws(()=>parseChecksumManifest('not a checksum'),/no SHA-256/);
 assert.throws(()=>parseChecksumManifest(hashA+'  artifact\n'+hashB+'  artifact'),/Duplicate filename/);
});
test('discovery remains pending until the official advisory lists a patched Node 24 version',async()=>{
 let calls=0;const fetchImpl=async url=>{calls++;assert.equal(url,ADVISORY_URL);return{ok:true,status:200,text:async()=>'The project will release new versions of the 26.x, 24.x and 22.x lines on or shortly after 2026-12-09.'};};
 const result=await discoverNodeSecurityRelease({currentVersion:'24.23.0',fetchImpl});
 assert.equal(result.status,'pending');assert.equal(calls,1);
});
test('discovery requires the advisory, official index, security release page and verified signature',async()=>{
 const checksums=hashA+'  node-v24.23.1-linux-x64.tar.xz\n'+hashB+'  node-v24.23.1.tar.gz',calls=[];
 const fetchImpl=async url=>{calls.push(url);
  if(url===ADVISORY_URL)return{ok:true,status:200,text:async()=>'<a href=\"/en/blog/release/v24.23.1\">Node.js v24.23.1</a>'};
  if(url==='https://nodejs.org/en/blog/release/v24.23.1')return{ok:true,status:200,text:async()=>'Node.js v24.23.1 (LTS). This is a security release.'};
  if(url==='https://nodejs.org/dist/index.json')return{ok:true,status:200,json:async()=>[{version:'v24.23.1',date:'2026-12-09',npm:'11.21.4',lts:'Krypton'}]};
  if(url==='https://nodejs.org/dist/v24.23.1/SHASUMS256.txt.asc')return{ok:true,status:200,arrayBuffer:async()=>Buffer.from('signed checksums')};
  throw new Error('Unexpected URL '+url);
 };
 const result=await discoverNodeSecurityRelease({currentVersion:'24.23.0',fetchImpl,keyring:'/pinned/keyring.kbx',verifySignature:async(bytes,keyring)=>{assert.equal(bytes.toString(),'signed checksums');assert.equal(keyring,'/pinned/keyring.kbx');return{text:checksums,signerFingerprint:'5BE8A3F6C8A5C01D106C0ADAC7E7AC2F3A1B2C3D'};}});
 assert.equal(result.status,'available');assert.equal(result.version,'24.23.1');assert.equal(result.npmVersion,'11.21.4');assert.equal(result.artifacts.binarySha256,hashA);assert.equal(result.artifacts.sourceSha256,hashB);assert.ok(calls.includes('https://nodejs.org/dist/v24.23.1/SHASUMS256.txt.asc'));
});
test('pin updater synchronizes all pins and metadata but does not claim C02 acceptance',async()=>{
 const paths=['.nvmrc','package.json','package-lock.json','docs/engineering/toolchain-lock.json','ops/runtime-requirements.json','THIRD_PARTY_NOTICES.md'];
 const files=Object.fromEntries(await Promise.all(paths.map(async path=>[path,await read(path)])));
 const release={status:'available',version:'24.23.1',npmVersion:'11.21.4',date:'2026-12-09',releasePageUrl:'https://nodejs.org/en/blog/release/v24.23.1',signatureUrl:'https://nodejs.org/dist/v24.23.1/SHASUMS256.txt.asc',signerFingerprint:'5BE8A3F6C8A5C01D106C0ADAC7E7AC2F3A1B2C3D',artifacts:{binaryName:'node-v24.23.1-linux-x64.tar.xz',binarySha256:hashA,sourceName:'node-v24.23.1.tar.gz',sourceSha256:hashB}};
 const updates=buildNodePinUpdates(files,release),pkg=JSON.parse(updates['package.json']),pl=JSON.parse(updates['package-lock.json']),lock=JSON.parse(updates['docs/engineering/toolchain-lock.json']),runtime=JSON.parse(updates['ops/runtime-requirements.json']);
 assert.equal(updates['.nvmrc'],'24.23.1\n');assert.equal(pkg.engines.node,'>=24.23.1 <25');assert.equal(pkg.packageManager,'npm@11.21.4');assert.equal(pl.packages[''].engines.node,pkg.engines.node);
 assert.equal(lock.runtimes.node.version,'24.23.1');assert.equal(lock.runtimes.node.npm_version,'11.21.4');assert.equal(lock.runtimes.node.artifacts.linux_x64.sha256,hashA);assert.equal(lock.runtimes.node.source.sha256,hashB);
 assert.equal(lock.security_freshness.blocking,false);assert.equal(lock.status,'pending_runtime_probe');assert.equal(lock.security_freshness.release_signature_verified,true);
 assert.equal(runtime.runtimes.node.version,'24.23.1');assert.equal(runtime.runtimes.node.npm,'11.21.4');
 assert.ok(updates['THIRD_PARTY_NOTICES.md'].includes('| Node.js Linux x64 runtime | 24.23.1 | MIT |'));assert.ok(updates['THIRD_PARTY_NOTICES.md'].includes('| npm bundled with Node.js | 11.21.4 |'));assert.ok(updates['THIRD_PARTY_NOTICES.md'].includes('Security freshness:**'));
 assert.equal(RELEASE_KEYS_COMMIT,'481637f813e912c4aa3622d7964ab426c97b8e8d');
});
