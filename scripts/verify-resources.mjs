import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { isAbsolute, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT=resolve(fileURLToPath(new URL('../',import.meta.url)));
const LOCK_PATH='docs/engineering/toolchain-lock.json', PACKAGE_PATH='package.json', PACKAGE_LOCK_PATH='package-lock.json', RUNTIME_PATH='ops/runtime-requirements.json', NOTICES_PATH='THIRD_PARTY_NOTICES.md';
const ALLOWED_LICENSES=new Set(['MIT','Apache-2.0','BSD-2-Clause','BSD-3-Clause','ISC','MPL-2.0','Artistic-2.0','CC0-1.0','Unlicense']);
const OFFICIAL_HOSTS=new Set(['go.dev','go.googlesource.com','nodejs.org','github.com','registry.npmjs.org']);
const REQUIRED_NOT_APPLICABLE=['provider','image','grammar','ruleset','dataset'];
function isRecord(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function sha256(bytes){return createHash('sha256').update(bytes).digest('hex');}
function isSha256(v){return typeof v==='string'&&/^[a-f0-9]{64}$/i.test(v);}
function isExactVersion(v){return typeof v==='string'&&/^\d+\.\d+\.\d+$/.test(v);}
function isOfficialHttpsUrl(v){try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password&&[...OFFICIAL_HOSTS].some(h=>u.hostname===h||u.hostname.endsWith('.'+h));}catch{return false;}}
function isInside(parent,candidate){const p=relative(parent,candidate);return p===''||(p!=='..'&&!p.startsWith('..'+sep)&&!isAbsolute(p));}
export function verifyDigest(bytes,expected){const actual=sha256(bytes);return{valid:isSha256(expected)&&actual===expected.toLowerCase(),actual,expected};}
export function validateResourceDescriptor(resource){
 const errors=[],fail=m=>errors.push(String(resource?.id||'resource')+': '+m);
 if(!isRecord(resource))return['resource descriptor must be an object'];
 if(typeof resource.id!=='string'||!resource.id.trim())fail('id is required');
 if(typeof resource.kind!=='string'||!resource.kind.trim())fail('kind is required');
 if(typeof resource.required!=='boolean')fail('required must be an explicit boolean');
 if(resource.required===false){if(resource.status!=='not_selected')fail('optional resources must be explicitly marked not_selected');if(typeof resource.reason!=='string'||!resource.reason.trim())fail('optional resources require a reason');if(resource.paid_or_cloud_required===true)fail('optional resources cannot become paid/cloud prerequisites');return errors;}
 if(resource.required!==true)return errors;
 if(resource.supported!==true)fail('unsupported required resource is a blocker');
 if(resource.kind==='image'){if(typeof resource.reference!=='string'||!/@sha256:[a-f0-9]{64}$/i.test(resource.reference))fail('container image must use an immutable @sha256 digest; floating tags are forbidden');}
 else if(!isExactVersion(resource.version))fail('required resource must use an exact semantic version');
 if(!isOfficialHttpsUrl(resource.source_url))fail('official HTTPS source URL is required');
 if(!isSha256(resource.sha256))fail('immutable SHA-256 digest is required');
 if(!ALLOWED_LICENSES.has(resource.license))fail('recognized SPDX license is required');
 if(resource.actual_sha256&&resource.actual_sha256.toLowerCase()!==String(resource.sha256).toLowerCase())fail('downloaded artifact checksum does not match the pinned SHA-256');
 return errors;
}
function compareVersions(a,b){const x=String(a).split('.').map(Number),y=String(b).split('.').map(Number);for(let i=0;i<3;i++){if((x[i]||0)<(y[i]||0))return-1;if((x[i]||0)>(y[i]||0))return 1;}return 0;}
export function validateResourceLock(lock,packageJson,packageLock){
 const errors=[],warnings=[],fail=m=>errors.push(m);
 if(!isRecord(lock)||lock.schema_version!==1||lock.project!=='Privattice')return{errors:['unsupported resource lock schema or project identity'],warnings};
 if(!['verified','pending_node_security_release','pending_runtime_probe'].includes(lock.status))fail('resource lock status is invalid');
 if(!isRecord(lock.policy)||lock.policy.exact_versions_required!==true||lock.policy.mutable_tags_allowed!==false||lock.policy.artifacts_require_sha256!==true||lock.policy.source_build_required!==true||lock.policy.no_paid_or_cloud_core_dependency!==true)fail('resource policy must require exact versions, immutable digests and a source-build route');
 const go=lock.runtimes?.go,node=lock.runtimes?.node;
 if(!isRecord(go)||!isExactVersion(go.version)||go.version_file!=='.go-version')fail('Go runtime pin or version-file reference is missing');
 if(!isRecord(node)||!isExactVersion(node.version)||node.version_file!=='.nvmrc')fail('Node runtime pin or version-file reference is missing');
 if(go){
  const binary=go.artifacts?.linux_amd64,source=go.source,bootstrap=go.bootstrap;
  const descriptors=[['Go binary',binary&&{id:'go-binary',kind:'runtime',required:true,supported:true,version:go.version,source_url:binary.url,sha256:binary.sha256,license:go.license}],['Go source',source&&{id:'go-source',kind:'runtime',required:true,supported:true,version:go.version,source_url:source.url,sha256:source.sha256,license:source.license}],['Go bootstrap',bootstrap&&{id:'go-bootstrap',kind:'runtime',required:true,supported:true,version:bootstrap.version,source_url:bootstrap.url,sha256:bootstrap.sha256,license:bootstrap.license}]];
  for(const [label,d] of descriptors)if(!d)fail(label+' artifact metadata is missing');else errors.push(...validateResourceDescriptor(d));
  if(go.license!=='BSD-3-Clause')fail('Go toolchain license must be BSD-3-Clause');
  if(!source?.build_documentation||!isOfficialHttpsUrl(source.build_documentation)||!Array.isArray(source.commands)||!source.commands.some(c=>c.includes('sha256sum --check')))fail('Go source-build route must include source checksum verification');
  if(!Array.isArray(bootstrap?.commands)||!bootstrap.commands.some(c=>c.includes('sha256sum --check')))fail('Go bootstrap route must include checksum verification');
  if(!bootstrap||compareVersions(bootstrap.version,bootstrap.minimum_version)<0||compareVersions(bootstrap.version,go.version)>=0||compareVersions(bootstrap.minimum_version,'1.24.6')<0)fail('Go bootstrap version does not satisfy the official Go source-build minimum');
 }
 if(node){
  const binary=node.artifacts?.linux_x64,source=node.source,npm=node.bundled_npm;
  const descriptors=[['Node binary',binary&&{id:'node-binary',kind:'runtime',required:true,supported:true,version:node.version,source_url:binary.url,sha256:binary.sha256,license:node.license}],['Node source',source&&{id:'node-source',kind:'runtime',required:true,supported:true,version:node.version,source_url:source.url,sha256:source.sha256,license:node.license}]];
  for(const [label,d] of descriptors)if(!d)fail(label+' artifact metadata is missing');else errors.push(...validateResourceDescriptor(d));
  if(node.license!=='MIT')fail('Node.js runtime license must be MIT');
  if(!source?.build_documentation||!isOfficialHttpsUrl(source.build_documentation)||!Array.isArray(source.commands)||!source.commands.some(c=>c.includes('sha256sum --check')))fail('Node.js source-build route must include source checksum verification');
  if(!isRecord(npm)||!isExactVersion(npm.version)||npm.license!=='Artistic-2.0'||npm.version!==node.npm_version)fail('bundled npm version/license does not match the Node release record');
  const advisory=lock.security_freshness;
  if(!isRecord(advisory)||typeof advisory.blocking!=='boolean'||!isOfficialHttpsUrl(advisory.advisory_url))fail('Node.js security freshness status and official advisory are required');
  else if(advisory.blocking)warnings.push(advisory.reason||('Node.js '+node.version+' is not security-current; pin the official patched LTS release before C02 acceptance.'));
 }
 if(!isRecord(packageJson)||!isRecord(packageLock)||packageLock.lockfileVersion!==3)fail('package.json and npm lockfile v3 are required');
 else{
  const nodeMajor=Number(String(node?.version||'').split('.')[0]);const expectedNodeRange='>='+node?.version+' <'+(nodeMajor+1);
  if(packageJson.engines?.node!==expectedNodeRange)fail('package.json Node engine range must match the exact pinned Node 24 release floor');
  if(packageJson.packageManager!=='npm@'+node?.npm_version)fail('packageManager must match the npm version bundled with Node');
  if(packageLock.packages?.['']?.engines?.node!==packageJson.engines.node)fail('package-lock root Node engine range is stale');
  for(const section of ['dependencies','devDependencies']){
   const declared=packageJson[section]||{},locked=packageLock.packages?.['']?.[section]||{};
   if(JSON.stringify(Object.keys(declared).sort().map(k=>[k,declared[k]]))!==JSON.stringify(Object.keys(locked).sort().map(k=>[k,locked[k]])))fail('package.json and package-lock root '+section+' do not match');
   for(const [name,version] of Object.entries(declared))if(!isExactVersion(version))fail('direct npm dependency '+name+' must use an exact version');
  }
  const packages=Object.entries(packageLock.packages||{}).filter(([p])=>p!==''),summary={};
  if(packages.length!==lock.web_dependencies?.package_count)fail('npm package count does not match the resource lock');
  for(const [path,value] of packages){
   const name=path.replace(/^node_modules\//,'');
   if(!isExactVersion(value.version))fail('npm package '+name+' has a non-exact version');
   if(!isOfficialHttpsUrl(value.resolved)||!value.resolved.startsWith('https://registry.npmjs.org/'))fail('npm package '+name+' is not resolved from the official npm registry');
   if(typeof value.integrity!=='string'||!/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(value.integrity))fail('npm package '+name+' is missing SHA-512 integrity');
   if(!ALLOWED_LICENSES.has(value.license))fail('npm package '+name+' has an unknown or missing SPDX license');
   summary[value.license]=(summary[value.license]||0)+1;
  }
  if(JSON.stringify(Object.entries(summary).sort())!==JSON.stringify(Object.entries(lock.web_dependencies?.license_summary||{}).sort()))fail('npm license summary does not match package-lock metadata');
 }
 for(const kind of ['providers','images','grammars','rulesets','datasets']){if(!Array.isArray(lock[kind]))fail(kind+' must be an explicit array');else if(lock[kind].length)fail(kind+' contains resources not approved by the C02 local-first contract');}
 const na=new Set((lock.not_applicable||[]).map(x=>x?.kind));for(const kind of REQUIRED_NOT_APPLICABLE)if(!na.has(kind))fail('missing explicit not-applicable reason for '+kind);
 const optional=lock.optional_resources?.find(x=>x?.id==='report-importer');
 if(!optional||optional.required!==false||optional.status!=='not_selected'||optional.paid_or_cloud_required!==false)fail('optional report importer must remain explicitly non-mandatory and non-cloud');
 if(!isRecord(lock.fixtures?.C01)||!isRecord(lock.fixtures?.C02))fail('C01 and C02 fixture provenance records are required');
 else for(const [id,f] of Object.entries(lock.fixtures))if(typeof f.manifest!=='string'||f.license!=='Apache-2.0'||f.provenance!=='repository_authored_synthetic'||!Number.isInteger(f.count)||f.count<1)fail(id+' fixture manifest metadata is incomplete');
 return{errors,warnings};
}
async function readJson(root,path){return JSON.parse(await readFile(resolve(root,path),'utf8'));}
async function validateFixtureManifest(root,path,expected){
 const errors=[],manifestPath=resolve(root,path),rootReal=await realpath(root),manifestReal=await realpath(manifestPath);
 if(!isInside(rootReal,manifestReal))return['fixture manifest escapes repository: '+path];
 const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
 if(manifest.provenance?.kind!=='repository_authored_synthetic'||manifest.provenance?.license!=='Apache-2.0'||manifest.provenance?.contains_real_customer_data!==false||!Array.isArray(manifest.provenance?.upstream_sources)||manifest.provenance.upstream_sources.length!==0)errors.push(path+' provenance/license is invalid');
 if(!Array.isArray(manifest.fixtures)||manifest.fixtures.length!==expected.count){errors.push(path+' fixture count mismatch');return errors;}
 for(const entry of manifest.fixtures){
  if(entry.license!=='Apache-2.0'||entry.provenance!=='repository_authored_synthetic')errors.push('fixture '+String(entry.id)+' lacks synthetic provenance/license');
  if(typeof entry.path!=='string'||!entry.path.startsWith(path.replace(/manifest\.json$/,''))||entry.path.split('/').some(p=>p==='..'||p==='.'||p==='')){errors.push('unsafe fixture path: '+String(entry.path));continue;}
  const filePath=resolve(root,entry.path),fileReal=await realpath(filePath);
  if(!isInside(rootReal,fileReal)){errors.push('fixture path escapes repository: '+entry.path);continue;}
  const bytes=await readFile(filePath),expectedHash=String(entry.sha256||'').replace(/^sha256:/,'');
  if(!isSha256(expectedHash)||sha256(bytes)!==expectedHash)errors.push('fixture SHA-256 mismatch: '+entry.id);
  try{JSON.parse(bytes.toString('utf8'));}catch{errors.push('fixture is not valid JSON: '+entry.id);}
 }
 return errors;
}
export async function validateRepository(root=ROOT){
 const errors=[],lock=await readJson(root,LOCK_PATH),pkg=await readJson(root,PACKAGE_PATH),pkgLock=await readJson(root,PACKAGE_LOCK_PATH),runtime=await readJson(root,RUNTIME_PATH),notices=await readFile(resolve(root,NOTICES_PATH),'utf8');
 const result=validateResourceLock(lock,pkg,pkgLock);errors.push(...result.errors);const warnings=[...result.warnings];
 if((await readFile(resolve(root,'.nvmrc'),'utf8')).trim()!==lock.runtimes?.node?.version)errors.push('.nvmrc does not match the pinned Node version');
 if((await readFile(resolve(root,'.go-version'),'utf8')).trim()!==lock.runtimes?.go?.version)errors.push('.go-version does not match the pinned Go version');
 if(runtime.runtimes?.node?.version!==lock.runtimes?.node?.version||runtime.runtimes?.node?.npm!==lock.runtimes?.node?.npm_version||runtime.runtimes?.go?.version!==lock.runtimes?.go?.version)errors.push('ops/runtime-requirements.json runtime pins are stale');
 if(runtime.providers?.length!==0||runtime.paid_or_cloud_account_required!==false)errors.push('runtime requirements must not introduce paid/cloud providers');
 for(const [name,version] of Object.entries(lock.web_dependencies?.direct_dependencies||{}))if(pkg.dependencies?.[name]!==version)errors.push('direct runtime dependency mismatch: '+name);
 for(const [name,version] of Object.entries(lock.web_dependencies?.direct_dev_dependencies||{}))if(pkg.devDependencies?.[name]!==version)errors.push('direct development dependency mismatch: '+name);
 const packages=Object.entries(pkgLock.packages||{}).filter(([p])=>p!=='');
 for(const [path,value] of packages){const name=path.replace(/^node_modules\//,'');if(!notices.includes('| '+name+' | '+value.version+' | '+value.license+' |'))errors.push('THIRD_PARTY_NOTICES.md is missing package/license inventory for '+name);}
 if(packages.length!==lock.web_dependencies?.package_count)errors.push('npm dependency inventory count mismatch');
 for(const f of Object.values(lock.fixtures||{}))errors.push(...await validateFixtureManifest(root,f.manifest,f));
 return{errors,warnings,lock,packageCount:packages.length};
}
export async function verifyArtifactFiles(directory,lock){
 const node=lock?.runtimes?.node,go=lock?.runtimes?.go;
 if(!node||!go)throw new Error('runtime lock is required for artifact verification');
 const errors=[],files=[
  {path:'go'+go.version+'.linux-amd64.tar.gz',expected:go.artifacts.linux_amd64.sha256},
  {path:'go'+go.version+'.src.tar.gz',expected:go.source.sha256},
  {path:'node-v'+node.version+'-linux-x64.tar.xz',expected:node.artifacts.linux_x64.sha256},
  {path:'node-v'+node.version+'.tar.gz',expected:node.source.sha256}
 ];
 for(const file of files){try{const actual=sha256(await readFile(resolve(directory,file.path)));if(actual!==file.expected)errors.push(file.path+' checksum mismatch: '+actual);}catch(e){errors.push(file.path+' is unavailable: '+e.message);}}
 return errors;
}
export function probeInstalledToolchains(lock,run=spawnSync){
 const errors=[];if(process.version!=='v'+lock.runtimes.node.version)errors.push('Node version mismatch: expected v'+lock.runtimes.node.version+', got '+process.version);
 const npm=run('npm',['--version'],{encoding:'utf8'});if(npm.error||npm.status!==0||npm.stdout.trim()!==lock.runtimes.node.npm_version)errors.push('npm version mismatch: expected '+lock.runtimes.node.npm_version+', got '+(npm.stdout||npm.stderr||npm.error?.message||'').trim());
 const go=run('go',['version'],{encoding:'utf8'});if(go.error||go.status!==0||!go.stdout.trim().startsWith('go version go'+lock.runtimes.go.version+' '))errors.push('Go version mismatch: expected go'+lock.runtimes.go.version+', got '+(go.stdout||go.stderr||go.error?.message||'').trim());
 return errors;
}
export function strictSecurityBlocked(lock){return lock.security_freshness?.blocking===true;}
function parseArgs(args){const o={probe:false,strictSecurity:false,artifactsDir:null};for(let i=0;i<args.length;i++){if(args[i]==='--probe')o.probe=true;else if(args[i]==='--strict-security')o.strictSecurity=true;else if(args[i]==='--artifacts-dir'&&args[i+1])o.artifactsDir=args[++i];else throw new Error('Usage: node scripts/verify-resources.mjs [--probe] [--strict-security] [--artifacts-dir PATH]');}return o;}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const o=parseArgs(process.argv.slice(2)),r=await validateRepository();if(o.probe)r.errors.push(...probeInstalledToolchains(r.lock));if(o.artifactsDir)r.errors.push(...await verifyArtifactFiles(o.artifactsDir,r.lock));
  if(r.errors.length){console.error('Privattice resource lock: FAILED');for(const e of r.errors)console.error('- '+e);process.exitCode=1;}
  else if(o.strictSecurity&&strictSecurityBlocked(r.lock)){console.error('Privattice resource lock: BLOCKED by pending official Node.js security release.');for(const w of r.warnings)console.error('- '+w);process.exitCode=2;}
  else{console.log('Privattice resource lock: PASS (metadata, npm inventory, fixture hashes and requested probes).');for(const w of r.warnings)console.warn('WARNING: '+w);console.log('Verified npm packages: '+r.packageCount);console.log('Engine execution: NOT PERFORMED; Go engine implementation begins at C03.');}
 }catch(e){console.error('Privattice resource lock: FAILED');console.error(e.message);process.exitCode=1;}
}
