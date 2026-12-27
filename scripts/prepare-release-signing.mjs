import {createPublicKey} from 'node:crypto';
import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {isAbsolute,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {canonicalManifest,keyFingerprint,inspectCandidate} from './verify-release.mjs';

const sha=/^[a-f0-9]{40}$/,hex=/^[a-f0-9]{64}$/;
const keys=['public_key','key_sha256','channel','source_commit','source_tree','last_accepted_revision'];
const safeInt=n=>Number.isSafeInteger(n)&&n>=0;
function requireValue(ok,code){if(!ok)throw Error(code);}
function outside(root,path){const rel=relative(root,path);return rel==='..'||rel.startsWith('../')||isAbsolute(rel);}
async function readBounded(path,max){
 const f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const before=await f.stat();requireValue(before.isFile()&&before.size>0&&before.size<=max,'SIGNING_FILE_INVALID');
  const raw=await f.readFile();const after=await f.stat();
  requireValue(raw.length===before.size&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs,'SIGNING_FILE_CHANGED');return raw;
 }finally{await f.close();}
}
function parse(raw){try{return JSON.parse(raw.toString('utf8'));}catch{throw Error('SIGNING_JSON_INVALID');}}

export async function prepareCandidateManifest(directory,trustFile,{revision,ttlHours,now=Math.floor(Date.now()/1000)}){
 requireValue(safeInt(now)&&safeInt(revision)&&revision>0&&safeInt(ttlHours)&&ttlHours>=1&&ttlHours<=24*30,'SIGNING_REVISION_OR_EXPIRY_INVALID');
 const root=await realpath(directory),trustPath=await realpath(trustFile);
 requireValue(outside(root,trustPath),'SIGNING_TRUST_MUST_BE_INDEPENDENT');
 const trust=parse(await readBounded(trustPath,16384));
 requireValue(trust&&typeof trust==='object'&&!Array.isArray(trust)&&Object.keys(trust).sort().join('|')===[...keys].sort().join('|'),'SIGNING_TRUST_SCHEMA');
 requireValue(typeof trust.public_key==='string'&&isAbsolute(trust.public_key)&&hex.test(trust.key_sha256)&&sha.test(trust.source_commit)&&sha.test(trust.source_tree)&&trust.channel==='candidate'&&safeInt(trust.last_accepted_revision),'SIGNING_TRUST_SCHEMA');
 requireValue(revision>trust.last_accepted_revision,'SIGNING_STALE_OR_REPLAYED');
 const keyPath=await realpath(trust.public_key);
 requireValue(outside(root,keyPath),'SIGNING_KEY_MUST_BE_INDEPENDENT');
 const pem=await readBounded(keyPath,16384);
 requireValue(/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/.test(pem.toString('latin1')),'SIGNING_PUBLIC_KEY_REQUIRED');
 const publicKey=createPublicKey(pem);requireValue(publicKey.asymmetricKeyType==='ed25519'&&keyFingerprint(pem)===trust.key_sha256,'SIGNING_UNTRUSTED_KEY');
 const {artifacts}=await inspectCandidate(root,trust.source_commit,trust.source_tree);
 return canonicalManifest({schema_version:1,project:'Privattice',channel:'candidate',platform:'linux/amd64',source_commit:trust.source_commit,source_tree:trust.source_tree,revision,issued_at:now,expires_at:now+ttlHours*3600,key_sha256:trust.key_sha256,artifacts});
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  requireValue(process.argv.length===6&&/^[1-9]\d*$/.test(process.argv[4])&&/^[1-9]\d*$/.test(process.argv[5]),'Usage: node scripts/prepare-release-signing.mjs /package-dir /independent-trust.json revision ttl-hours');
  process.stdout.write(await prepareCandidateManifest(process.argv[2],process.argv[3],{revision:Number(process.argv[4]),ttlHours:Number(process.argv[5])}));
 }catch(error){console.error('RELEASE_PREPARATION_FAILED: '+(error.code??error.message));process.exitCode=1;}
}
