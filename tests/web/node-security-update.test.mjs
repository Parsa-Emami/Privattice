import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
 ADVISORY_URL,NODE_CHANGELOG_URL,RELEASE_KEYS_COMMIT,
 compareVersions,parseAdvisoryNode24Version,parseNode24SecurityChangelog,
 parseChecksumManifest,discoverNodeSecurityRelease,buildNodePinUpdates
} from '../../scripts/update-node-security-pin.mjs';

const root=new URL('../../',import.meta.url),read=async path=>readFile(new URL(path,root),'utf8');
const hashA='a'.repeat(64),hashB='b'.repeat(64);
const releaseSection='<a id="24.24.0"></a>\n\n## 2026-12-09, Version 24.24.0 Krypton (LTS)\n\nThis is a security release.\n\nCVE-2026-143941 – High\nCVE-2026-143942 – High\n\n<a id="24.23.0"></a>\n\n## 2026-11-30, Version 24.23.0 Krypton (LTS)\n\nRoutine release.\n';
const tagPage='<h1>v24.24.0</h1><p>Verified</p><p>This tag was signed with the committer’s verified signature.</p>';
const releasePageUrl='https://github.com/nodejs/node/releases/tag/v24.24.0';
const pinnedChangelogUrl='https://raw.githubusercontent.com/nodejs/node/v24.24.0/doc/changelogs/CHANGELOG_V24.md';

test('advisory parser accepts only a newer exact Node 24 release',()=>{
 assert.equal(parseAdvisoryNode24Version('<a href="/en/blog/release/v24.23.1">Node.js v24.23.1 (LTS)</a>','24.23.0'),'24.23.1');
 assert.equal(parseAdvisoryNode24Version('Node.js v24.23.1 is mentioned in plain text but is not linked as an official release','24.23.0'),null);
 assert.equal(parseAdvisoryNode24Version('Node.js v24.23.0 (LTS)','24.23.0'),null);
 assert.equal(parseAdvisoryNode24Version('Node.js v26.14.0 (LTS)','24.23.0'),null);
 assert.equal(parseAdvisoryNode24Version('The project will release new versions of 26.x, 24.x and 22.x','24.23.0'),null);
 assert.equal(compareVersions('24.23.10','24.23.9')>0,true);
});

test('official v24 changelog parser accepts only newer dated HIGH security releases',()=>{
 assert.deepEqual(parseNode24SecurityChangelog(releaseSection,'24.23.0'),{
  version:'24.24.0',date:'2026-12-09',
  body:'\nThis is a security release.\n\nCVE-2026-143941 – High\nCVE-2026-143942 – High\n\n'
 });
 assert.equal(parseNode24SecurityChangelog(releaseSection,'24.24.0'),null);
 assert.equal(parseNode24SecurityChangelog(releaseSection.replace('This is a security release.','Routine release.'),'24.23.0'),null);
 assert.equal(parseNode24SecurityChangelog(releaseSection.replace('2026-12-09','2026-12-08'),'24.23.0'),null);
});

test('checksum parser rejects empty and duplicate manifests',()=>{
 assert.deepEqual([...parseChecksumManifest(hashA+'  node-v24.24.0-linux-x64.tar.xz\n'+hashB+'  node-v24.24.0.tar.gz').keys()],['node-v24.24.0-linux-x64.tar.xz','node-v24.24.0.tar.gz']);
 assert.throws(()=>parseChecksumManifest('not a checksum'),/no SHA-256/);
 assert.throws(()=>parseChecksumManifest(hashA+'  artifact\n'+hashB+'  artifact'),/Duplicate filename/);
});

test('discovery remains pending when advisory and official v24 changelog have no newer HIGH security release',async()=>{
 const calls=[];
 const fetchImpl=async url=>{
  calls.push(url);
  if(url===ADVISORY_URL)return{ok:true,status:200,text:async()=>'The project will release new versions of the 26.x, 24.x and 22.x lines on or shortly after 2026-12-09.'};
  if(url===NODE_CHANGELOG_URL)return{ok:true,status:200,text:async()=>'No newer security release.'};
  throw new Error('Unexpected URL '+url);
 };
 const result=await discoverNodeSecurityRelease({currentVersion:'24.23.0',fetchImpl});
 assert.equal(result.status,'pending');
 assert.deepEqual(calls,[ADVISORY_URL,NODE_CHANGELOG_URL]);
});

test('discovery verifies immutable release changelog, GitHub signed tag, distribution index and PGP checksum manifest',async()=>{
 const checksums=hashA+'  node-v24.24.0-linux-x64.tar.xz\n'+hashB+'  node-v24.24.0.tar.gz',calls=[];
 const fetchImpl=async url=>{
  calls.push(url);
  if(url===ADVISORY_URL)return{ok:true,status:200,text:async()=>'The project will release new versions of the 26.x, 24.x and 22.x lines on or shortly after 2026-12-09.'};
  if(url===NODE_CHANGELOG_URL)return{ok:true,status:200,text:async()=>releaseSection};
  if(url===pinnedChangelogUrl)return{ok:true,status:200,text:async()=>releaseSection};
  if(url===releasePageUrl)return{ok:true,status:200,text:async()=>tagPage};
  if(url==='https://nodejs.org/dist/index.json')return{ok:true,status:200,json:async()=>[{version:'v24.24.0',date:'2026-12-07',npm:'11.21.3',lts:'Krypton',security:true}]};
  if(url==='https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.asc')return{ok:true,status:200,arrayBuffer:async()=>Buffer.from('signed checksums')};
  throw new Error('Unexpected URL '+url);
 };
 const result=await discoverNodeSecurityRelease({
  currentVersion:'24.23.0',fetchImpl,keyring:'/pinned/keyring.kbx',
  verifySignature:async(bytes,keyring)=>{
   assert.equal(bytes.toString(),'signed checksums');assert.equal(keyring,'/pinned/keyring.kbx');
   return{text:checksums,signerFingerprint:'5BE8A3F6C8A5C01D106C0ADAC7E7AC2F3A1B2C3D'};
  }
 });
 assert.equal(result.status,'available');
 assert.equal(result.version,'24.24.0');
 assert.equal(result.npmVersion,'11.21.3');
 assert.equal(result.date,'2026-12-09');
 assert.equal(result.distributionDate,'2026-12-07');
 assert.equal(result.releaseTagVerified,true);
 assert.equal(result.releaseTagVerification,'valid');
 assert.equal(result.artifacts.binarySha256,hashA);
 assert.equal(result.artifacts.sourceSha256,hashB);
 assert.ok(calls.includes(pinnedChangelogUrl));
 assert.ok(calls.includes(releasePageUrl));
 assert.ok(calls.includes('https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.asc'));
});

test('discovery rejects unsigned GitHub tags and distribution entries not marked security=true',async()=>{
 const makeFetch=({tagVerified=true,security=true}={})=>async url=>{
  if(url===ADVISORY_URL)return{ok:true,status:200,text:async()=>'No linked release yet.'};
  if(url===NODE_CHANGELOG_URL)return{ok:true,status:200,text:async()=>releaseSection};
  if(url===pinnedChangelogUrl)return{ok:true,status:200,text:async()=>releaseSection};
  if(url===releasePageUrl)return{ok:true,status:200,text:async()=>tagVerified?tagPage:'<h1>v24.24.0</h1><p>Unverified</p>'};
  if(url==='https://nodejs.org/dist/index.json')return{ok:true,status:200,json:async()=>[{version:'v24.24.0',date:'2026-12-07',npm:'11.21.3',lts:'Krypton',security}]};
  if(url==='https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.asc')return{ok:true,status:200,arrayBuffer:async()=>Buffer.from('signature')};
  throw new Error('Unexpected URL '+url);
 };
 await assert.rejects(discoverNodeSecurityRelease({currentVersion:'24.23.0',fetchImpl:makeFetch({tagVerified:false}),keyring:'/pinned/keyring.kbx',verifySignature:async()=>({text:hashA+'  node-v24.24.0-linux-x64.tar.xz\n'+hashB+'  node-v24.24.0.tar.gz',signerFingerprint:'5BE8A3F6C8A5C01D106C0ADAC7E7AC2F3A1B2C3D'})}),/tag signature is not verified/);
 await assert.rejects(discoverNodeSecurityRelease({currentVersion:'24.23.0',fetchImpl:makeFetch({security:false}),keyring:'/pinned/keyring.kbx',verifySignature:async()=>({text:hashA+'  node-v24.24.0-linux-x64.tar.xz\n'+hashB+'  node-v24.24.0.tar.gz',signerFingerprint:'5BE8A3F6C8A5C01D106C0ADAC7E7AC2F3A1B2C3D'})}),/does not mark .* as a security release/);
});

test('pin updater synchronizes all pins and metadata but does not claim C02 acceptance',async()=>{
 const paths=['.nvmrc','package.json','package-lock.json','docs/engineering/toolchain-lock.json','ops/runtime-requirements.json','THIRD_PARTY_NOTICES.md'];
 const files=Object.fromEntries(await Promise.all(paths.map(async path=>[path,await read(path)])));
 const release={
  status:'available',version:'24.24.0',npmVersion:'11.21.3',date:'2026-12-09',distributionDate:'2026-12-07',
  releasePageUrl,releaseChangelogUrl:pinnedChangelogUrl,
  releaseTagVerified:true,releaseTagVerification:'valid',releaseTagDate:'2026-12-09',
  signatureUrl:'https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.asc',
  signerFingerprint:'5BE8A3F6C8A5C01D106C0ADAC7E7AC2F3A1B2C3D',
  artifacts:{binaryName:'node-v24.24.0-linux-x64.tar.xz',binarySha256:hashA,sourceName:'node-v24.24.0.tar.gz',sourceSha256:hashB}
 };
 const updates=buildNodePinUpdates(files,release),pkg=JSON.parse(updates['package.json']),pl=JSON.parse(updates['package-lock.json']),lock=JSON.parse(updates['docs/engineering/toolchain-lock.json']),runtime=JSON.parse(updates['ops/runtime-requirements.json']);
 assert.equal(updates['.nvmrc'],'24.24.0\n');
 assert.equal(pkg.engines.node,'>=24.24.0 <25');
 assert.equal(pkg.packageManager,'npm@11.21.3');
 assert.equal(pl.packages[''].engines.node,pkg.engines.node);
 assert.equal(lock.runtimes.node.version,'24.24.0');
 assert.equal(lock.runtimes.node.npm_version,'11.21.3');
 assert.equal(lock.runtimes.node.artifacts.linux_x64.sha256,hashA);
 assert.equal(lock.runtimes.node.source.sha256,hashB);
 assert.equal(lock.runtimes.node.release_tag_verified,true);
 assert.equal(lock.runtimes.node.distribution_index_date,'2026-12-07');
 assert.equal(lock.security_freshness.blocking,false);
 assert.equal(lock.status,'pending_runtime_probe');
 assert.equal(lock.security_freshness.release_signature_verified,true);
 assert.equal(runtime.runtimes.node.version,'24.24.0');
 assert.equal(runtime.runtimes.node.npm,'11.21.3');
 assert.ok(updates['THIRD_PARTY_NOTICES.md'].includes('| Node.js Linux x64 runtime | 24.24.0 | MIT |'));
 assert.ok(updates['THIRD_PARTY_NOTICES.md'].includes('| npm bundled with Node.js | 11.21.3 |'));
 assert.ok(updates['THIRD_PARTY_NOTICES.md'].includes('Security freshness:**'));
 assert.throws(()=>buildNodePinUpdates(files,{...release,releaseTagVerified:false}),/GitHub-verified official Node.js release tag/);
 assert.equal(RELEASE_KEYS_COMMIT,'481637f813e912c4aa3622d7964ab426c97b8e8d');
});
