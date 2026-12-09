import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
 ADVISORY_URL,NODE_RELEASES_API,NODE_RELEASES_URL,RELEASE_KEYS_COMMIT,
 compareVersions,parseAdvisoryNode24Version,parseGitHubSecurityNode24Release,
 parseChecksumManifest,discoverNodeSecurityRelease,buildNodePinUpdates
} from '../../scripts/update-node-security-pin.mjs';

const root=new URL('../../',import.meta.url),read=async path=>readFile(new URL(path,root),'utf8');
const hashA='a'.repeat(64),hashB='b'.repeat(64);
const releaseBody='This is a security release.\n\nCVE-2026-143941 – High\nCVE-2026-143942 – High';
const releaseRecord={
 tag_name:'v24.24.0',draft:false,prerelease:false,published_at:'2026-12-09T08:56:39Z',
 html_url:'https://github.com/nodejs/node/releases/tag/v24.24.0',body:releaseBody
};
const tagSha='a'.repeat(40);
const tagRef={ref:'refs/tags/v24.24.0',object:{sha:tagSha,type:'tag'}};
const tagRecord={
 tag:'v24.24.0',tagger:{date:'2026-12-09T08:04:39Z'},
 message:'2026-12-09 Node.js v24.24.0 Krypton (LTS) Release\n\nThis is a security release.\n\nCVE-2026-143941 – High',
 verification:{verified:true,reason:'valid'}
};

test('advisory parser accepts only a newer exact Node 24 release',()=>{
 assert.equal(parseAdvisoryNode24Version('<a href="/en/blog/release/v24.23.1">Node.js v24.23.1 (LTS)</a>','24.23.0'),'24.23.1');
 assert.equal(parseAdvisoryNode24Version('Node.js v24.23.1 is mentioned in plain text but is not linked as an official release','24.23.0'),null);
 assert.equal(parseAdvisoryNode24Version('Node.js v24.23.0 (LTS)','24.23.0'),null);
 assert.equal(parseAdvisoryNode24Version('Node.js v26.14.0 (LTS)','24.23.0'),null);
 assert.equal(parseAdvisoryNode24Version('The project will release new versions of 26.x, 24.x and 22.x','24.23.0'),null);
 assert.equal(compareVersions('24.23.10','24.23.9')>0,true);
});

test('GitHub release discovery accepts only newer stable v24 HIGH security releases published in the announced window',()=>{
 const releases=[
  releaseRecord,
  {...releaseRecord,tag_name:'v24.25.0',published_at:'2026-12-08T23:59:59Z'},
  {...releaseRecord,tag_name:'v24.26.0',draft:true},
  {...releaseRecord,tag_name:'v24.27.0',prerelease:true},
  {...releaseRecord,tag_name:'v25.0.0'},
  {...releaseRecord,tag_name:'v24.28.0',body:'This is a security release. Low severity only.'},
  {...releaseRecord,tag_name:'v24.29.0',body:'Routine feature release. High performance.'}
 ];
 assert.deepEqual(parseGitHubSecurityNode24Release(releases,'24.23.0'),{version:'24.24.0',publishedAt:'2026-12-09T08:56:39Z'});
 assert.equal(parseGitHubSecurityNode24Release(releases,'24.24.0'),null);
});

test('checksum parser rejects empty and duplicate manifests',()=>{
 assert.deepEqual([...parseChecksumManifest(hashA+'  node-v24.24.0-linux-x64.tar.xz\n'+hashB+'  node-v24.24.0.tar.gz').keys()],['node-v24.24.0-linux-x64.tar.xz','node-v24.24.0.tar.gz']);
 assert.throws(()=>parseChecksumManifest('not a checksum'),/no SHA-256/);
 assert.throws(()=>parseChecksumManifest(hashA+'  artifact\n'+hashB+'  artifact'),/Duplicate filename/);
});

test('discovery remains pending when neither advisory nor official GitHub releases list a patched v24 release',async()=>{
 const calls=[];
 const fetchImpl=async url=>{
  calls.push(url);
  if(url===ADVISORY_URL)return{ok:true,status:200,text:async()=>'The project will release new versions of the 26.x, 24.x and 22.x lines on or shortly after 2026-12-09.'};
  if(url===NODE_RELEASES_URL)return{ok:true,status:200,json:async()=>[]};
  throw new Error('Unexpected URL '+url);
 };
 const result=await discoverNodeSecurityRelease({currentVersion:'24.23.0',fetchImpl});
 assert.equal(result.status,'pending');
 assert.deepEqual(calls,[ADVISORY_URL,NODE_RELEASES_URL]);
});

test('discovery verifies official GitHub release metadata, signed tag, security index and PGP checksum manifest',async()=>{
 const checksums=hashA+'  node-v24.24.0-linux-x64.tar.xz\n'+hashB+'  node-v24.24.0.tar.gz',calls=[];
 const fetchImpl=async url=>{
  calls.push(url);
  if(url===ADVISORY_URL)return{ok:true,status:200,text:async()=>'The project will release new versions of the 26.x, 24.x and 22.x lines on or shortly after 2026-12-09.'};
  if(url===NODE_RELEASES_URL)return{ok:true,status:200,json:async()=>[releaseRecord]};
  if(url===NODE_RELEASES_API+'/releases/tags/v24.24.0')return{ok:true,status:200,json:async()=>releaseRecord};
  if(url===NODE_RELEASES_API+'/git/ref/tags/v24.24.0')return{ok:true,status:200,json:async()=>tagRef};
  if(url===NODE_RELEASES_API+'/git/tags/'+tagSha)return{ok:true,status:200,json:async()=>tagRecord};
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
 assert.equal(result.publishedAt,'2026-12-09T08:56:39Z');
 assert.equal(result.distributionDate,'2026-12-07');
 assert.equal(result.releaseTagVerified,true);
 assert.equal(result.releaseTagVerification,'valid');
 assert.equal(result.artifacts.binarySha256,hashA);
 assert.equal(result.artifacts.sourceSha256,hashB);
 assert.ok(calls.includes('https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.asc'));
});

test('discovery rejects an unverified release tag and an index entry not marked as a security release',async()=>{
 const makeFetch=({verified=true,security=true}={})=>async url=>{
  if(url===ADVISORY_URL)return{ok:true,status:200,text:async()=>'No linked release yet.'};
  if(url===NODE_RELEASES_URL)return{ok:true,status:200,json:async()=>[releaseRecord]};
  if(url===NODE_RELEASES_API+'/releases/tags/v24.24.0')return{ok:true,status:200,json:async()=>releaseRecord};
  if(url===NODE_RELEASES_API+'/git/ref/tags/v24.24.0')return{ok:true,status:200,json:async()=>tagRef};
  if(url===NODE_RELEASES_API+'/git/tags/'+tagSha)return{ok:true,status:200,json:async()=>({...tagRecord,verification:{verified,reason:verified?'valid':'unknown'}})};
  if(url==='https://nodejs.org/dist/index.json')return{ok:true,status:200,json:async()=>[{version:'v24.24.0',date:'2026-12-07',npm:'11.21.3',lts:'Krypton',security}]};
  if(url==='https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.asc')return{ok:true,status:200,arrayBuffer:async()=>Buffer.from('signature')};
  throw new Error('Unexpected URL '+url);
 };
 await assert.rejects(discoverNodeSecurityRelease({currentVersion:'24.23.0',fetchImpl:makeFetch({verified:false}),keyring:'/pinned/keyring.kbx',verifySignature:async()=>({text:hashA+'  node-v24.24.0-linux-x64.tar.xz\n'+hashB+'  node-v24.24.0.tar.gz',signerFingerprint:'5BE8A3F6C8A5C01D106C0ADAC7E7AC2F3A1B2C3D'})}),/tag signature is not verified/);
 await assert.rejects(discoverNodeSecurityRelease({currentVersion:'24.23.0',fetchImpl:makeFetch({security:false}),keyring:'/pinned/keyring.kbx',verifySignature:async()=>({text:hashA+'  node-v24.24.0-linux-x64.tar.xz\n'+hashB+'  node-v24.24.0.tar.gz',signerFingerprint:'5BE8A3F6C8A5C01D106C0ADAC7E7AC2F3A1B2C3D'})}),/does not mark .* as a security release/);
});

test('pin updater synchronizes all pins and metadata but does not claim C02 acceptance',async()=>{
 const paths=['.nvmrc','package.json','package-lock.json','docs/engineering/toolchain-lock.json','ops/runtime-requirements.json','THIRD_PARTY_NOTICES.md'];
 const files=Object.fromEntries(await Promise.all(paths.map(async path=>[path,await read(path)])));
 const release={
  status:'available',version:'24.24.0',npmVersion:'11.21.3',date:'2026-12-09',
  publishedAt:'2026-12-09T08:56:39Z',distributionDate:'2026-12-07',
  releasePageUrl:'https://github.com/nodejs/node/releases/tag/v24.24.0',
  releaseTagVerified:true,releaseTagVerification:'valid',releaseTagDate:'2026-12-09T08:04:39Z',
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
