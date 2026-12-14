import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prepareCandidateManifest} from '../../scripts/prepare-release-signing.mjs';
import {verifyRelease,keyFingerprint} from '../../scripts/verify-release.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
test('C35 owner preparation is candidate-only and interoperates with detached offline signing',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'c35-owner-signing-'));
 try{
  const pkg=join(dir,'package'),outside=join(dir,'trust');await mkdir(pkg);await mkdir(outside);
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const pem=publicKey.export({type:'spki',format:'pem'}),key=join(outside,'public.pem'),trustPath=join(outside,'trust.json');
  await writeFile(key,pem);
  const trust={public_key:key,key_sha256:keyFingerprint(pem),channel:'candidate',source_commit:'a'.repeat(40),source_tree:'b'.repeat(40),last_accepted_revision:1};
  const putTrust=async(t=trust,path=trustPath)=>writeFile(path,JSON.stringify(t));
  await putTrust();
  const runtime=Buffer.from('synthetic runtime bytes'),source=Buffer.from('synthetic source bytes');
  await writeFile(join(pkg,'privattice-linux-amd64.tar.gz'),runtime);await writeFile(join(pkg,'privattice-source.tar.gz'),source);
  await writeFile(join(pkg,'SHA256SUMS.txt'),'synthetic test manifest\n');
  const ev={schema_version:1,passed:true,reproducible_payload:true,reproducible_archive:true,scope:'candidate',published:false,source_commit:trust.source_commit,source_tree:trust.source_tree,runtime_archive_sha256:hash(runtime),source_archive_sha256:hash(source)};
  const evPath=join(pkg,'package-evidence.json');await writeFile(evPath,JSON.stringify(ev));
  const now=1800000000,options={revision:2,ttlHours:24,now};
  const bytes=await prepareCandidateManifest(pkg,trustPath,options);
  await assert.rejects(access(join(pkg,'release.json')),{code:'ENOENT'});
  await assert.rejects(access(join(pkg,'release.sig')),{code:'ENOENT'});
  await assert.rejects(prepareCandidateManifest(pkg,trustPath,{...options,revision:1}),/STALE/);
  await assert.rejects(prepareCandidateManifest(pkg,trustPath,{...options,ttlHours:721}),/EXPIRY/);
  await putTrust({...trust,channel:'stable'});await assert.rejects(prepareCandidateManifest(pkg,trustPath,options),/TRUST_SCHEMA/);
  await putTrust({...trust,key_sha256:'0'.repeat(64)});await assert.rejects(prepareCandidateManifest(pkg,trustPath,options),/UNTRUSTED_KEY/);
  await putTrust({...trust,source_tree:'c'.repeat(40)});await assert.rejects(prepareCandidateManifest(pkg,trustPath,options),/EVIDENCE_MISMATCH/);
  await putTrust();await putTrust(trust,join(pkg,'trust.json'));await assert.rejects(prepareCandidateManifest(pkg,join(pkg,'trust.json'),options),/INDEPENDENT/);
  const inPackage=join(pkg,'public.pem');await writeFile(inPackage,pem);await putTrust({...trust,public_key:inPackage});await assert.rejects(prepareCandidateManifest(pkg,trustPath,options),/INDEPENDENT/);
  await putTrust();await writeFile(evPath,JSON.stringify({...ev,published:true}));await assert.rejects(prepareCandidateManifest(pkg,trustPath,options),/EVIDENCE_MISMATCH/);
  await writeFile(evPath,JSON.stringify(ev));
  await writeFile(join(pkg,'release.json'),bytes);
  await writeFile(join(pkg,'release.sig'),sign(null,bytes,privateKey).toString('base64')+'\n');
  const proof=await verifyRelease(pkg,trust,{now});assert.equal(proof.verified,true);assert.equal(proof.revision,2);
  await writeFile(join(pkg,'privattice-linux-amd64.tar.gz'),Buffer.from('changed'));
  await assert.rejects(verifyRelease(pkg,trust,{now}),/ARTIFACT_MISMATCH/);
  await assert.rejects(prepareCandidateManifest(pkg,trustPath,options),/EVIDENCE_MISMATCH/);
  assert.deepEqual(await readFile(join(pkg,'release.json')),bytes);
 }finally{await rm(dir,{recursive:true,force:true});}
});
