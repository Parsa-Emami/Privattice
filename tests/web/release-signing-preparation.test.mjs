import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,access,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prepareCandidateManifest} from '../../scripts/prepare-release-signing.mjs';
import {verifyRelease,keyFingerprint,canonicalManifest,measureArtifacts} from '../../scripts/verify-release.mjs';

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
  const ev={schema_version:1,passed:true,source_commit:trust.source_commit,source_tree:trust.source_tree,source_archive_sha256:hash(source),runtime_archive_sha256:hash(runtime),runtime_files:2,reproducible_payload:true,reproducible_archive:true,scope:'candidate',published:false};
  const evPath=join(pkg,'package-evidence.json'),evBytes=JSON.stringify(ev,null,2)+'\n';
  await writeFile(evPath,evBytes);
  const sumsPath=join(pkg,'SHA256SUMS.txt');
  const sums=hash(evBytes)+'  package-evidence.json\n'+hash(runtime)+'  privattice-linux-amd64.tar.gz\n'+hash(source)+'  privattice-source.tar.gz\n';
  await writeFile(sumsPath,sums);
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
  await rm(join(pkg,'trust.json'));await rm(inPackage);
  await putTrust();await writeFile(evPath,JSON.stringify({...ev,published:true}));await assert.rejects(prepareCandidateManifest(pkg,trustPath,options),/EVIDENCE_MISMATCH/);
  await writeFile(evPath,evBytes);
  await writeFile(sumsPath,sums+'unexpected\n');
  await assert.rejects(prepareCandidateManifest(pkg,trustPath,options),/CHECKSUM_MISMATCH/);
  // Even a valid test signature cannot excuse inconsistent checksum bytes.
  const bad=canonicalManifest({...JSON.parse(bytes),artifacts:await measureArtifacts(pkg)});
  await writeFile(join(pkg,'release.json'),bad);
  await writeFile(join(pkg,'release.sig'),sign(null,bad,privateKey).toString('base64')+'\n');
  await assert.rejects(verifyRelease(pkg,trust,{now}),/CHECKSUM_MISMATCH/);
  await writeFile(sumsPath,sums);
  await writeFile(join(pkg,'release.json'),bytes);
  await writeFile(join(pkg,'release.sig'),sign(null,bytes,privateKey).toString('base64')+'\n');
  const proof=await verifyRelease(pkg,trust,{now});assert.equal(proof.verified,true);assert.equal(proof.revision,2);
  const extra=join(pkg,'.unlisted');
  for(const create of [()=>writeFile(extra,'unexpected'),()=>mkdir(extra),()=>symlink('release.sig',extra)]){
   await create();
   await assert.rejects(verifyRelease(pkg,trust,{now}),/ARTIFACT_SET/);
   await rm(extra,{recursive:true});
  }
  assert.equal((await verifyRelease(pkg,trust,{now})).verified,true);
  const sigPath=join(pkg,'release.sig'),signature=await readFile(sigPath),nonAscii=Buffer.from(signature);
  nonAscii[0]|=128;await writeFile(sigPath,nonAscii);
  await assert.rejects(verifyRelease(pkg,trust,{now}),/SIGNATURE_FORMAT/);
  await writeFile(sigPath,signature);
  await writeFile(key,privateKey.export({type:'pkcs8',format:'pem'}));
  await assert.rejects(verifyRelease(pkg,trust,{now}),/PUBLIC_KEY_REQUIRED/);
  await writeFile(key,pem);
  await writeFile(join(pkg,'privattice-linux-amd64.tar.gz'),Buffer.from('changed'));
  await assert.rejects(verifyRelease(pkg,trust,{now}),/ARTIFACT_MISMATCH/);
  await assert.rejects(prepareCandidateManifest(pkg,trustPath,options),/ARTIFACT_SET/);
  assert.deepEqual(await readFile(join(pkg,'release.json')),bytes);
  await rm(join(pkg,'release.json'));await rm(sigPath);
  await assert.rejects(prepareCandidateManifest(pkg,trustPath,options),/EVIDENCE_MISMATCH/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
