import {createHash,createPublicKey,verify} from 'node:crypto';
import {constants} from 'node:fs';
import {open,realpath,readdir} from 'node:fs/promises';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';

export const artifacts=Object.freeze(['SHA256SUMS.txt','package-evidence.json','privattice-linux-amd64.tar.gz','privattice-source.tar.gz']);
const hex=/^[a-f0-9]{64}$/,commit=/^[a-f0-9]{40}$/;
const integer=n=>Number.isSafeInteger(n)&&n>=0;
function demand(ok,code){if(!ok)throw Error(code);}
function keys(obj,expected){return obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).sort().join('|')===[...expected].sort().join('|');}
function parse(raw,code){try{return JSON.parse(raw.toString('utf8'));}catch{throw Error(code);}}
async function regular(path,max,consume){
 const f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const s=await f.stat();demand(s.isFile()&&s.size>0&&s.size<=max,'RELEASE_FILE_INVALID');
  const value=await consume(f,s.size);const after=await f.stat();
  demand(after.size===s.size&&after.mtimeMs===s.mtimeMs&&after.ctimeMs===s.ctimeMs,'RELEASE_FILE_CHANGED');
  return value;
 }finally{await f.close();}
}
const small=(path,max)=>regular(path,max,f=>f.readFile());
export function keyFingerprint(key){return createHash('sha256').update(createPublicKey(key).export({format:'der',type:'spki'})).digest('hex');}
export async function measureArtifacts(directory){
 const out=[];
 for(const name of artifacts){
  const max=name.endsWith('.tar.gz')?128*1024*1024:1024*1024;
  out.push(await regular(join(directory,name),max,async(f,size)=>{
   const h=createHash('sha256');let count=0;
   for await(const chunk of f.createReadStream({autoClose:false})){count+=chunk.length;demand(count<=max,'RELEASE_FILE_LIMIT');h.update(chunk);}
   demand(count===size,'RELEASE_FILE_CHANGED');return {name,bytes:count,sha256:h.digest('hex')};
  }));
 }
 return out;
}
// Verify the candidate's internal claims before preparing a manifest and again
// after checking a signature. Source identity must come from outside the bundle.
async function checkPackage(root,identity,observed){
 const [sums,evidence,runtime,source]=observed;
 async function measuredBytes(entry){
  const raw=await small(join(root,entry.name),1024*1024);
  demand(raw.length===entry.bytes&&createHash('sha256').update(raw).digest('hex')===entry.sha256,'RELEASE_FILE_CHANGED');
  return raw;
 }
 const raw=await measuredBytes(evidence);
 const ev=parse(raw,'RELEASE_EVIDENCE_INVALID');
 const expected={
  schema_version:1,passed:true,source_commit:identity.source_commit,source_tree:identity.source_tree,
  source_archive_sha256:source.sha256,runtime_archive_sha256:runtime.sha256,
  runtime_files:ev?.runtime_files,reproducible_payload:true,reproducible_archive:true,scope:'candidate',published:false
 };
 // package-product emits one deterministic representation. This also excludes
 // duplicate keys and contradictory pass, source or publication declarations.
 demand(integer(expected.runtime_files)&&expected.runtime_files>0&&
  raw.equals(Buffer.from(JSON.stringify(expected,null,2)+'\n')),'RELEASE_EVIDENCE_MISMATCH');
 const checksums=observed.slice(1).map(a=>a.sha256+'  '+a.name+'\n').join('');
 demand((await measuredBytes(sums)).equals(Buffer.from(checksums)),'RELEASE_CHECKSUM_MISMATCH');
 demand(JSON.stringify(await measureArtifacts(root))===JSON.stringify(observed),'RELEASE_ARTIFACT_CHANGED');
}
async function checkInventory(root,expected){
 const entries=await readdir(root,{withFileTypes:true});
 demand(entries.length===expected.length&&entries.every(e=>e.isFile()&&expected.includes(e.name)),'RELEASE_ARTIFACT_SET');
}
export async function inspectCandidate(directory,sourceCommit,sourceTree){
 demand([sourceCommit,sourceTree].every(x=>typeof x==='string'&&commit.test(x)),'RELEASE_SOURCE_REQUIRED');
 const root=await realpath(directory);
 await checkInventory(root,artifacts);
 const identity={source_commit:sourceCommit,source_tree:sourceTree};
 const observed=await measureArtifacts(root);
 await checkPackage(root,identity,observed);
 await checkInventory(root,artifacts);
 return {schema_version:1,scope:'unsigned-candidate',...identity,artifacts:observed,
  integrity_checked:true,signature_verified:false,publication_authorized:false};
}
export function canonicalManifest(m){
 demand(keys(m,['schema_version','project','channel','platform','source_commit','source_tree','revision','issued_at','expires_at','key_sha256','artifacts']),'RELEASE_MANIFEST_SCHEMA');
 demand(m.schema_version===1&&m.project==='Privattice'&&['candidate','stable'].includes(m.channel)&&m.platform==='linux/amd64','RELEASE_MANIFEST_SCOPE');
 demand([m.source_commit,m.source_tree].every(x=>typeof x==='string'&&commit.test(x))&&typeof m.key_sha256==='string'&&hex.test(m.key_sha256),'RELEASE_MANIFEST_IDENTITY');
 demand(integer(m.revision)&&m.revision>0&&integer(m.issued_at)&&integer(m.expires_at)&&m.expires_at>m.issued_at&&m.expires_at-m.issued_at<=90*86400,'RELEASE_MANIFEST_TIME');
 demand(Array.isArray(m.artifacts)&&m.artifacts.length===artifacts.length,'RELEASE_ARTIFACT_SET');
 const files=m.artifacts.map((a,i)=>{
  demand(keys(a,['name','bytes','sha256'])&&a.name===artifacts[i]&&integer(a.bytes)&&a.bytes>0&&typeof a.sha256==='string'&&hex.test(a.sha256),'RELEASE_ARTIFACT_SET');
  return {name:a.name,bytes:a.bytes,sha256:a.sha256};
 });
 return Buffer.from(JSON.stringify({schema_version:1,project:'Privattice',channel:m.channel,platform:'linux/amd64',source_commit:m.source_commit,source_tree:m.source_tree,revision:m.revision,issued_at:m.issued_at,expires_at:m.expires_at,key_sha256:m.key_sha256,artifacts:files})+'\n');
}
export async function verifyRelease(directory,trust,{now=Math.floor(Date.now()/1000)}={}){
 demand(keys(trust,['public_key','key_sha256','channel','source_commit','source_tree','last_accepted_revision']),'RELEASE_TRUST_SCHEMA');
 demand(isAbsolute(trust.public_key)&&hex.test(trust.key_sha256)&&commit.test(trust.source_commit)&&commit.test(trust.source_tree)&&integer(trust.last_accepted_revision)&&integer(now),'RELEASE_TRUST_SCHEMA');
 const root=await realpath(directory),keyPath=await realpath(trust.public_key);
 const rel=relative(root,keyPath);demand(rel.startsWith('../')||isAbsolute(rel),'RELEASE_KEY_MUST_BE_INDEPENDENT');
 const signedFiles=[...artifacts,'release.json','release.sig'];
 await checkInventory(root,signedFiles);
 const pem=await small(keyPath,16384);
 demand(/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/.test(pem.toString('latin1')),'RELEASE_PUBLIC_KEY_REQUIRED');
 const key=createPublicKey(pem);
 demand(key.asymmetricKeyType==='ed25519'&&keyFingerprint(pem)===trust.key_sha256,'RELEASE_UNTRUSTED_KEY');
 const raw=await small(join(root,'release.json'),16384),m=parse(raw,'RELEASE_MANIFEST_JSON');
 demand(raw.equals(canonicalManifest(m)),'RELEASE_NONCANONICAL_MANIFEST');
 const sigText=(await small(join(root,'release.sig'),256)).toString('latin1');
 demand(/^[A-Za-z0-9+/]{86}==\n$/.test(sigText),'RELEASE_SIGNATURE_FORMAT');
 const sig=Buffer.from(sigText.trim(),'base64');
 demand(sig.toString('base64')+'\n'===sigText&&sig.length===64&&verify(null,raw,key,sig),'RELEASE_UNTRUSTED_SIGNATURE');
 demand(m.key_sha256===trust.key_sha256&&m.channel===trust.channel&&m.source_commit===trust.source_commit&&m.source_tree===trust.source_tree,'RELEASE_IDENTITY_MISMATCH');
 demand(m.issued_at<=now&&now<m.expires_at,'RELEASE_EXPIRED_OR_NOT_YET_VALID');
 demand(m.revision>trust.last_accepted_revision,'RELEASE_STALE_OR_REPLAYED');
 const observed=await measureArtifacts(root);
 demand(JSON.stringify(observed)===JSON.stringify(m.artifacts),'RELEASE_ARTIFACT_MISMATCH');
 await checkPackage(root,m,observed);
 await checkInventory(root,signedFiles);
 demand(raw.equals(await small(join(root,'release.json'),16384))&&
  sigText===(await small(join(root,'release.sig'),256)).toString('latin1'),'RELEASE_SIGNATURE_FILES_CHANGED');
 return {verified:true,project:m.project,channel:m.channel,source_commit:m.source_commit,source_tree:m.source_tree,revision:m.revision,key_sha256:m.key_sha256,artifacts:observed,authorization_decision:false};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  demand(process.argv.length===4,'Usage: node scripts/verify-release.mjs /package-dir /independent-trust.json');
  const directory=await realpath(resolve(process.argv[2])),trustPath=await realpath(resolve(process.argv[3]));
  const rel=relative(directory,trustPath);demand(rel.startsWith('../')||isAbsolute(rel),'RELEASE_TRUST_MUST_BE_INDEPENDENT');
  const trust=parse(await small(trustPath,16384),'RELEASE_TRUST_JSON');
  console.log(JSON.stringify(await verifyRelease(directory,trust)));
 }catch(error){console.error('RELEASE_VERIFICATION_FAILED: '+(error.code??error.message));process.exitCode=1;}
}
