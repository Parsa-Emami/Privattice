import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cp,mkdir,mkdtemp,readFile,readdir,rename,rm,stat,lstat,writeFile,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {packageSource} from './package-source.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const run=(cwd,cmd,args,opts={})=>execFileSync(cmd,args,{cwd,encoding:'utf8',timeout:180000,maxBuffer:32*1024*1024,...opts}).trim();
const json=async p=>JSON.parse(await readFile(p,'utf8'));
const writeJSON=(p,x)=>writeFile(p,JSON.stringify(x,null,2)+'\n',{mode:0o644});
const compare=(a,b)=>a<b?-1:a>b?1:0;
async function files(dir,prefix=''){
 const out=[];
 for(const e of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>compare(a.name,b.name))){
  const p=join(dir,e.name),name=prefix+e.name;
  if(e.isDirectory())out.push(...await files(p,name+'/'));
  else if(e.isFile())out.push(name);else throw Error('Nonregular package entry: '+name);
 }
 return out.sort(compare);
}
async function copy(from,to){await mkdir(dirname(to),{recursive:true});await cp(from,to,{recursive:true,errorOnExist:true,force:false});}
async function digestTree(dir){return Object.fromEntries(await Promise.all((await files(dir)).map(async p=>[p,hash(await readFile(join(dir,p)))])));}
async function notices(src,out,lock,goRoot){
 const installed=[];
 const packages=await json(join(src,'package-lock.json'));
 for(const [path,p] of Object.entries(packages.packages).sort(([a],[b])=>compare(a,b))){
  if(!path)continue;
  assert.match(path,/^node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/);
  assert.ok(p.version&&p.license&&p.resolved?.startsWith('https://registry.npmjs.org/')&&p.integrity?.startsWith('sha512-'),'Unknown dependency metadata: '+path);
  const installedPath=join(src,path);try{await access(installedPath);}catch{if(!p.optional)throw Error('Missing locked dependency: '+path);continue;}
  const actual=await json(join(installedPath,'package.json'));assert.equal(actual.version,p.version);assert.equal(actual.license,p.license);
  const names=(await readdir(installedPath,{withFileTypes:true})).filter(x=>x.isFile()&&/^(licen[cs]e|copying|notice|third.party.notices)([._-].*)?$/i.test(x.name)).map(x=>x.name).sort(compare);
  const runtime=['react','react-dom','scheduler'].includes(actual.name);
  if(runtime&&names.length===0)throw Error('Missing bundled runtime license: '+path);
  if(names.length){for(const name of names)await copy(join(installedPath,name),join(out,'licenses/npm',actual.name,name));}
  installed.push({name:actual.name,version:p.version,license:p.license,scope:runtime?'bundled-runtime':'build-only',integrity:p.integrity,source:p.resolved,license_files:names.map(n=>'licenses/npm/'+actual.name+'/'+n)});
 }
 // Include Go license, patent grant and third-party notices found in the
 // selected toolchain source tree. No Go toolchain executable is bundled.
 await copy(join(goRoot,'LICENSE'),join(out,'licenses/go/LICENSE'));
 await copy(join(goRoot,'PATENTS'),join(out,'licenses/go/PATENTS'));
 const scan=async(dir,relativePath='')=>{
  for(const e of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>compare(a.name,b.name))){
   const p=join(dir,e.name),rel=relativePath+e.name;
   if(e.isDirectory())await scan(p,rel+'/');
   else if(e.isFile()&&/^(licen[cs]e|copying|notice|patents)([._-].*)?$/i.test(e.name))await copy(p,join(out,'licenses/go/src',rel));
  }
 };
 await scan(join(goRoot,'src'));
 for(const name of ['react','react-dom','scheduler'])assert.ok(installed.some(p=>p.name===name&&p.scope==='bundled-runtime'));
 return installed;
}
export async function packageFull(destination){
 assert.equal(process.platform,'linux');assert.equal(process.arch,'x64');
 const lock=await json(join(root,'docs/engineering/toolchain-lock.json'));
 assert.equal(process.version,'v'+lock.runtimes.node.version);
 assert.equal(run(root,'npm',['--version']),lock.runtimes.node.npm_version);
 assert.match(run(root,'go',['version']),new RegExp('^go version go'+lock.runtimes.go.version.replaceAll('.','\\.')+' linux/amd64$'));
 const commit=run(root,'git',['rev-parse','HEAD']),tree=run(root,'git',['rev-parse','HEAD^{tree}']),epoch=run(root,'git',['show','-s','--format=%ct',commit]);
 // Build only from the committed source, never copy arbitrary working-tree
 // files or existing dist artifacts. Refuse dirty packaging implementation.
 for(const p of ['scripts/package-product.mjs','scripts/package-source.mjs'])assert.deepEqual(await readFile(join(root,p)),Buffer.from(execFileSync('git',['show',commit+':'+p],{cwd:root})));
 try{await lstat(destination);throw Error('Destination already exists');}catch(e){if(e.code!=='ENOENT')throw e;}
 await mkdir(dirname(destination),{recursive:true});
 const temp=await mkdtemp(join(dirname(destination),'.package-stage-'));
 try{
  const publish=join(temp,'publish');await mkdir(publish);
  const sourcePath=join(publish,'privattice-source.tar.gz');const source=await packageSource(sourcePath,commit);
  const runtimeDirs=[];
  for(let i=0;i<2;i++){
   const build=join(temp,'build-'+i);await mkdir(build);
   run(root,'tar',['-xzf',sourcePath,'-C',build]);const src=join(build,'privattice-source');
   const env={...process.env,CGO_ENABLED:'0',GOTOOLCHAIN:'local',SOURCE_DATE_EPOCH:epoch,TZ:'UTC',LC_ALL:'C'};
   run(src,'npm',['run','setup'],{env,stdio:['ignore','pipe','pipe']});
   const out=join(temp,'runtime-'+i);await mkdir(out);
   const names=['dist/web','dist/engine/privattice','scripts/start-local.mjs','scripts/serve-web.mjs','scripts/private-owner.mjs','apps/web/src/lib/runtime-config.mjs','ops/local-runtime.json','ops/web','LICENSE','NOTICE','THIRD_PARTY_NOTICES.md','docs/engineering/toolchain-lock.json','docs/engineering/RESOURCE_LOCK.md','docs/release/ARTIFACTS.md','docs/engineering/WEB_RUNBOOK.md','package-lock.json','go.mod','tests/fixtures/privattice/C31'];
   for(const name of names)await copy(join(src,name),join(out,name));
   const runtimeVersion=run(src,join(out,'dist/engine/privattice'),['--version']);assert.equal(runtimeVersion,'Privattice Engine '+(await json(join(src,'package.json'))).version);
   const runtimePackage=await json(join(src,'package.json'));
   const installed=await notices(src,out,lock,run(src,'go',['env','GOROOT']));
   const components=installed.map(p=>({type:'library',name:p.name,version:p.version,'bom-ref':'pkg:npm/'+p.name+'@'+p.version,purl:'pkg:npm/'+p.name+'@'+p.version,scope:p.scope==='bundled-runtime'?'required':'optional',licenses:[{license:{id:p.license}}],externalReferences:[{type:'distribution',url:p.source}],properties:[{name:'privattice:scope',value:p.scope},{name:'privattice:lock-integrity',value:p.integrity}]}));
   components.push({type:'library',name:'Go standard library',version:lock.runtimes.go.version,licenses:[{license:{id:'BSD-3-Clause'}}],properties:[{name:'privattice:scope',value:'linked-runtime'}]});
   components.push({type:'platform',name:'Node.js',version:lock.runtimes.node.version,licenses:[{license:{id:'MIT'}}],properties:[{name:'privattice:scope',value:'external-prerequisite-not-redistributed'}]});
   await writeJSON(join(out,'sbom.cdx.json'),{bomFormat:'CycloneDX',specVersion:'1.6',version:1,metadata:{component:{type:'application',name:'Privattice',version:runtimePackage.version,licenses:[{license:{id:'Apache-2.0'}}]}},components});
   await writeJSON(join(out,'dependency-inventory.json'),{schema_version:1,installed,locked_packages:Object.entries((await json(join(src,'package-lock.json'))).packages).filter(([p])=>p).map(([path,p])=>({path,version:p.version,license:p.license,integrity:p.integrity,source:p.resolved,optional:p.optional===true})),go_dependencies:'standard library only'});
   await writeJSON(join(out,'provenance.json'),{schema_version:1,source_commit:commit,source_tree:tree,source_archive_sha256:source.sha256,source_date_epoch:Number(epoch),platform:'linux/amd64',toolchain:{go:lock.runtimes.go.version,node:lock.runtimes.node.version,npm:lock.runtimes.node.npm_version},build_recipe:'npm run setup; CGO_ENABLED=0; GOTOOLCHAIN=local; SOURCE_DATE_EPOCH from Git',required_providers:[],scope:'complete-local-runtime-candidate',signed:false,core_ready:false,published:false});
   await writeFile(join(out,'README.md'), '# Privattice local runtime candidate\n\nVerify SHA256SUMS.txt before running. Exact Node '+lock.runtimes.node.version+' is required; no npm install or Go compiler required to run this bundle. From this directory run node scripts/start-local.mjs --data-dir /absolute/new-data. For private mode use scripts/private-owner.mjs and --private-auth-file. Loopback only. No public or multi-user deployment. See docs/release/ARTIFACTS.md.\n');
   const entries=await digestTree(out);await writeFile(join(out,'SHA256SUMS.txt'),Object.entries(entries).map(([p,h])=>h+'  '+p).join('\n')+'\n');
   runtimeDirs.push(out);
  }
  const first=await digestTree(runtimeDirs[0]),second=await digestTree(runtimeDirs[1]);assert.deepEqual(first,second,'Independent build payloads differ');
  const archive=join(publish,'privattice-linux-amd64.tar.gz');
  // Fixed metadata and sorted paths, no host owner IDs or build timestamps.
  run(root,'tar',['--sort=name','--format=gnu','--mtime=@'+epoch,'--owner=0','--group=0','--numeric-owner','-czf',archive,'-C',runtimeDirs[0],'.']);
  const secondArchive=join(temp,'second.tar.gz');
  run(root,'tar',['--sort=name','--format=gnu','--mtime=@'+epoch,'--owner=0','--group=0','--numeric-owner','-czf',secondArchive,'-C',runtimeDirs[1],'.']);
  assert.equal(hash(await readFile(archive)),hash(await readFile(secondArchive)),'Archive reproducibility failed');
  const result={schema_version:1,passed:true,source_commit:commit,source_tree:tree,source_archive_sha256:source.sha256,runtime_archive_sha256:hash(await readFile(archive)),runtime_files:Object.keys(first).length,reproducible_payload:true,reproducible_archive:true,scope:'candidate',published:false};
  await writeJSON(join(publish,'package-evidence.json'),result);
  const sums=await digestTree(publish);await writeFile(join(publish,'SHA256SUMS.txt'),Object.entries(sums).map(([p,h])=>h+'  '+p).join('\n')+'\n');
  await rename(publish,destination);return result;
 }finally{await rm(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(process.argv.length>3)throw Error('Usage: node scripts/package-product.mjs [new-output-directory]');
 console.log(JSON.stringify(await packageFull(resolve(process.argv[2]??join(root,'dist/full-release')))));
}
