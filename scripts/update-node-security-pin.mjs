import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT=resolve(fileURLToPath(new URL('../',import.meta.url)));
export const ADVISORY_URL='https://nodejs.org/en/blog/vulnerability/december-2026-security-releases';
export const RELEASE_KEYS_COMMIT='481637f813e912c4aa3622d7964ab426c97b8e8d';
const RELEASE_INDEX_URL='https://nodejs.org/dist/index.json';
const RELEASE_DATE_FLOOR='2026-12-09';
const FILES=['.nvmrc','package.json','package-lock.json','docs/engineering/toolchain-lock.json','ops/runtime-requirements.json','THIRD_PARTY_NOTICES.md'];
function exactVersion(v){return typeof v==='string'&&/^\d+\.\d+\.\d+$/.test(v);}
export function compareVersions(a,b){const x=String(a).split('.').map(Number),y=String(b).split('.').map(Number);for(let i=0;i<3;i++){if((x[i]||0)!==(y[i]||0))return(x[i]||0)-(y[i]||0);}return 0;}
export function parseAdvisoryNode24Version(html,currentVersion){
 const versions=[...String(html).matchAll(/href=[\"'][^\"']*\\/blog\\/release\\/v(24\\.\\d+\\.\\d+)[\"']/gi)].map(m=>m[1]).filter(v=>exactVersion(v)&&compareVersions(v,currentVersion)>0);
 versions.sort(compareVersions);return versions.at(-1)||null;
}
export function parseChecksumManifest(text){
 const entries=new Map();
 for(const line of String(text).split(/\r?\n/)){
  const m=/^([a-f0-9]{64})\s+\*?(.+?)\s*$/i.exec(line.trim());if(!m)continue;
  if(entries.has(m[2]))throw new Error('Duplicate filename in signed Node.js checksum manifest: '+m[2]);
  entries.set(m[2],m[1].toLowerCase());
 }
 if(entries.size===0)throw new Error('Signed Node.js checksum manifest contains no SHA-256 records.');
 return entries;
}
async function checkedResponse(fetchImpl,url){
 const response=await fetchImpl(url,{redirect:'error',headers:{'user-agent':'Privattice-Node-Security-Pin-Updater'}});
 if(!response.ok)throw new Error('Official source returned HTTP '+response.status+': '+url);
 return response;
}
async function fetchText(fetchImpl,url){return(await checkedResponse(fetchImpl,url)).text();}
async function fetchJson(fetchImpl,url){return(await checkedResponse(fetchImpl,url)).json();}
async function fetchBytes(fetchImpl,url){return Buffer.from(await(await checkedResponse(fetchImpl,url)).arrayBuffer());}
export async function verifySignedChecksums(signatureBytes,keyring,run=spawnSync){
 if(!keyring)throw new Error('A pinned Node.js release keyring is required; checksum verification cannot be skipped.');
 const dir=await mkdtemp(join(tmpdir(),'privattice-node-shasums-')),signaturePath=join(dir,'SHASUMS256.txt.asc'),outputPath=join(dir,'SHASUMS256.txt');
 try{
  await writeFile(signaturePath,signatureBytes);
  const result=run('gpgv',['--status-fd','1','--keyring',keyring,'--output',outputPath,signaturePath],{encoding:'utf8'});
  if(result.error||result.status!==0)throw new Error('Node.js SHASUMS PGP signature verification failed: '+(result.stderr||result.error?.message||'gpgv exit '+result.status));
  const fingerprint=(result.stdout||'').match(/\[GNUPG:\] VALIDSIG ([A-F0-9]{40,64})/i)?.[1]?.toUpperCase();
  if(!fingerprint)throw new Error('gpgv did not report a validated Node.js release-signing fingerprint.');
  return{text:await readFile(outputPath,'utf8'),signerFingerprint:fingerprint};
 }finally{await rm(dir,{recursive:true,force:true});}
}
export async function discoverNodeSecurityRelease({currentVersion,fetchImpl=fetch,keyring,verifySignature=verifySignedChecksums}){
 if(!exactVersion(currentVersion))throw new Error('Current Node.js pin must be an exact semantic version.');
 const advisory=await fetchText(fetchImpl,ADVISORY_URL);
 const candidate=parseAdvisoryNode24Version(advisory,currentVersion);
 if(!candidate)return{status:'pending',currentVersion,advisoryUrl:ADVISORY_URL};
 const releasePageUrl='https://nodejs.org/en/blog/release/v'+candidate;
 const releasePage=await fetchText(fetchImpl,releasePageUrl);
 if(!releasePage.includes(candidate)||!/security release/i.test(releasePage))throw new Error('The exact Node.js release page does not identify '+candidate+' as a security release.');
 const index=await fetchJson(fetchImpl,RELEASE_INDEX_URL);
 const entry=Array.isArray(index)?index.find(x=>x?.version==='v'+candidate):null;
 if(!entry)throw new Error('Node.js '+candidate+' is listed by the advisory but is absent from the official distribution index.');
 if(entry.date<RELEASE_DATE_FLOOR)throw new Error('Node.js security release date predates the announced December 2026 patch window.');
 if(!exactVersion(entry.npm))throw new Error('Official Node.js distribution index does not provide an exact bundled npm version.');
 if(!entry.lts)throw new Error('The patched Node.js 24 release is not marked LTS in the official distribution index.');
 const signatureUrl='https://nodejs.org/dist/v'+candidate+'/SHASUMS256.txt.asc';
 const signatureBytes=await fetchBytes(fetchImpl,signatureUrl);
 const verified=await verifySignature(signatureBytes,keyring);
 const checksums=parseChecksumManifest(verified.text);
 const binaryName='node-v'+candidate+'-linux-x64.tar.xz',sourceName='node-v'+candidate+'.tar.gz';
 const binarySha256=checksums.get(binaryName),sourceSha256=checksums.get(sourceName);
 if(!binarySha256||!sourceSha256)throw new Error('Signed Node.js checksum manifest is missing the Linux x64 binary or source archive.');
 return{status:'available',version:candidate,npmVersion:entry.npm,date:entry.date,lts:entry.lts,releasePageUrl,signatureUrl,signerFingerprint:verified.signerFingerprint,artifacts:{binaryName,binarySha256,sourceName,sourceSha256}};
}
function parseJson(files,path){try{return JSON.parse(files[path]);}catch(e){throw new Error('Cannot parse '+path+': '+e.message);}}
function setTableRow(text,label,row){
 const lines=text.split(/\r?\n/),index=lines.findIndex(line=>line.startsWith('| '+label+' |'));
 if(index<0)throw new Error('Third-party inventory row is missing: '+label);
 lines[index]=row;return lines.join('\n');
}
export function buildNodePinUpdates(files,release){
 if(release?.status!=='available'||!exactVersion(release.version)||!exactVersion(release.npmVersion))throw new Error('A fully verified Node.js security release is required.');
 const pkg=parseJson(files,'package.json'),pkgLock=parseJson(files,'package-lock.json'),toolchain=parseJson(files,'docs/engineering/toolchain-lock.json'),runtime=parseJson(files,'ops/runtime-requirements.json');
 const current=toolchain.runtimes?.node?.version;
 if(!exactVersion(current)||compareVersions(release.version,current)<=0)throw new Error('The proposed Node.js release must be newer than the committed pin.');
 if(release.date<RELEASE_DATE_FLOOR||!/^([a-f0-9]{64})$/i.test(release.artifacts?.binarySha256||'')||!/^([a-f0-9]{64})$/i.test(release.artifacts?.sourceSha256||''))throw new Error('The proposed Node.js release date or signed SHA-256 values are invalid.');
 const version=release.version,npm=release.npmVersion,major=Number(version.split('.')[0]),base='https://nodejs.org/dist/v'+version+'/';
 const engineRange='>='+version+' <'+(major+1);
 pkg.engines=pkg.engines||{};pkg.engines.node=engineRange;pkg.packageManager='npm@'+npm;
 pkgLock.packages=pkgLock.packages||{};pkgLock.packages['']=pkgLock.packages['']||{};pkgLock.packages[''].engines=pkgLock.packages[''].engines||{};pkgLock.packages[''].engines.node=engineRange;
 const node=toolchain.runtimes.node;
 node.version=version;node.npm_version=npm;node.official_release_page=release.releasePageUrl;
 node.artifacts.linux_x64.url=base+release.artifacts.binaryName;node.artifacts.linux_x64.sha256=release.artifacts.binarySha256;
 node.artifacts.linux_x64.integrity_source=base+'SHASUMS256.txt';node.artifacts.linux_x64.integrity_source_signature=release.signatureUrl+' (PGP verified against Node.js release keyring)';
 node.source.url=base+release.artifacts.sourceName;node.source.sha256=release.artifacts.sourceSha256;node.source.build_documentation='https://github.com/nodejs/node/blob/v'+version+'/BUILDING.md';
 node.source.commands=['curl --fail --location --output '+release.artifacts.sourceName+' '+node.source.url,"echo '"+release.artifacts.sourceSha256+'  '+release.artifacts.sourceName+"' | sha256sum --check",'tar -xzf '+release.artifacts.sourceName,'cd node-'+version+' && ./configure','make -j4'];
 node.bundled_npm.version=npm;node.bundled_npm.source='https://github.com/npm/cli/tree/v'+npm;
 toolchain.status='pending_runtime_probe';
 toolchain.security_freshness={...toolchain.security_freshness,status:'patched_release_pinned',checked_on:release.date,pinned_version:version,pinned_version_release_date:release.date,blocking:false,release_page:release.releasePageUrl,release_signature_verified:true,signer_fingerprint:release.signerFingerprint,reason:'The official Node.js 24.x HIGH-severity security release is pinned and its signed checksum manifest was verified. C02 final acceptance still requires CI artifact downloads, runtime probes, regression tests and evidence refresh.'};
 runtime.current_shell_requires=runtime.current_shell_requires||[];runtime.current_shell_requires[1]='Node.js '+version+' (npm '+npm+' bundled)';
 runtime.runtimes.node={version,npm,license:'MIT',source:release.releasePageUrl};
 runtime.security_note='Node.js '+version+' is the official patched 24.x security release. Its signed SHASUMS manifest was verified with the pinned Node.js release keyring; C02 acceptance remains pending runtime/artifact probes and CI.';
 let notices=files['THIRD_PARTY_NOTICES.md'];
 notices=setTableRow(notices,'Node.js Linux x64 runtime','| Node.js Linux x64 runtime | '+version+' | MIT | '+node.artifacts.linux_x64.url+' | '+release.artifacts.binarySha256+' |');
 notices=setTableRow(notices,'Node.js source archive','| Node.js source archive | '+version+' | MIT | '+node.source.url+' | '+release.artifacts.sourceSha256+' |');
 notices=setTableRow(notices,'npm bundled with Node.js','| npm bundled with Node.js | '+npm+' | Artistic-2.0 | https://github.com/npm/cli/tree/v'+npm+' | Bundled in the official Node.js distribution; not separately redistributed |');
 const start=notices.indexOf('**Security freshness blocker:**'),end=notices.indexOf('\n## npm dependency inventory',start);
 if(start<0||end<0)throw new Error('Third-party security freshness paragraph is missing.');
 notices=notices.slice(0,start)+'**Security freshness:** Node.js '+version+' is the patched 24.x release listed by the official December 2026 security advisory. Its release SHASUMS manifest was verified against the pinned Node.js release keyring; CI must still download and verify both committed artifacts and probe the installed runtime before C02 acceptance. See '+ADVISORY_URL+'.'+notices.slice(end);
 return{'.nvmrc':version+'\n','package.json':JSON.stringify(pkg,null,2)+'\n','package-lock.json':JSON.stringify(pkgLock,null,2)+'\n','docs/engineering/toolchain-lock.json':JSON.stringify(toolchain,null,2)+'\n','ops/runtime-requirements.json':JSON.stringify(runtime,null,2)+'\n','THIRD_PARTY_NOTICES.md':notices};
}
export async function applyNodePinUpdate(root,release){
 const files={};for(const path of FILES)files[path]=await readFile(resolve(root,path),'utf8');
 const updates=buildNodePinUpdates(files,release);
 for(const [path,content] of Object.entries(updates))await writeFile(resolve(root,path),content);
 return Object.keys(updates);
}
function parseArgs(args){const o={mode:'check',keyring:null};for(let i=0;i<args.length;i++){if(args[i]==='--check')o.mode='check';else if(args[i]==='--apply')o.mode='apply';else if(args[i]==='--keyring'&&args[i+1])o.keyring=args[++i];else throw new Error('Usage: node scripts/update-node-security-pin.mjs [--check|--apply] --keyring PATH');}return o;}
async function main(){
 const options=parseArgs(process.argv.slice(2)),lock=JSON.parse(await readFile(resolve(ROOT,'docs/engineering/toolchain-lock.json'),'utf8'));
 const release=await discoverNodeSecurityRelease({currentVersion:lock.runtimes.node.version,keyring:options.keyring});
 if(release.status==='pending'){console.log('Node.js 24.x security release: PENDING. Official advisory does not yet list a newer patched v24 release.');return;}
 console.log('Verified official Node.js security release '+release.version+'; npm '+release.npmVersion+'; signer '+release.signerFingerprint+'.');
 if(options.mode==='check'){console.error('NODE_SECURITY_UPDATE_REQUIRED: update the pinned Node.js runtime before accepting C02.');process.exitCode=3;return;}
 const changed=await applyNodePinUpdate(ROOT,release);
 if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,'updated=true\nrelease_version='+release.version+'\n');
 console.log('Updated '+changed.length+' synchronized pin/inventory files. C02 is still pending CI and evidence acceptance; do not mark verified from this updater alone.');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{await main();}catch(e){console.error('Node.js security pin update failed closed: '+e.message);process.exitCode=1;}}
