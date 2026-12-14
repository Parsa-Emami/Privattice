import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { access, mkdtemp, readFile, writeFile, rm, readdir, stat, statfs } from 'node:fs/promises';
import { createServer } from 'node:net';
import http from 'node:http';
import { availableParallelism, cpus, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { startLocal } from './start-local.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const digest=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const command=(name,args)=>execFileSync(name,args,{cwd:root,encoding:'utf8',timeout:10000}).trim();
const now=()=>performance.now();
const sleep=ms=>new Promise(done=>setTimeout(done,ms));

export function validateScenario(s){
 assert.equal(s?.schema_version,1);assert.equal(s.id,'c28-local-runtime-v1');assert.equal(s.synthetic,true);assert.equal(s.license,'Apache-2.0');assert.equal(s.profile,'local-private');assert.deepEqual(s.required_providers,[]);
 assert.deepEqual(s.hardware,{cpu_quota:2,memory_bytes:2147483648,min_free_disk_bytes:10737418240,swap_bytes:0});
 assert.deepEqual(s.workloads,[{id:'lower',vertices:2000,relationships:10000},{id:'target',vertices:10000,relationships:50000}]);
 assert.equal(s.repetitions,3);assert.deepEqual(s.query,{source_entity_id:'p',target_entity_id:'r',max_depth:6,max_paths:100,max_expanded_vertices:10000,deadline_ms:2000});
 assert.deepEqual(s.overload,{vertices:10001,relationships:10,parallel_requests:8});
 assert.deepEqual(s.limits,{max_analysis_ms:2500,max_commit_ms:8000,max_csr_bytes:8388608});
 assert.deepEqual(s.expected,{paths:[['p','g0','r']],relationship_ids:['m0','a0'],confidence:0.95,authority:false,queue_busy:429,over_count:422,over_query:422});
 return s;
}
export function generateSnapshot(vertices,relationships,id){
 assert.ok(Number.isSafeInteger(vertices)&&vertices>=5&&vertices<=10001);
 assert.ok(Number.isSafeInteger(relationships)&&relationships>=2&&relationships<=50000);
 assert.ok(/^[a-z0-9-]{1,64}$/.test(id));
 const observed_at='2026-12-01T12:00:00Z',tenant_id='t';
 const entities=[],edges=[];
 const entity=(id,kind)=>entities.push({id,kind,tenant_id,display_name:id,source_ref:id});
 entity('p','principal');entity('r','resource');
 for(let i=0;i<vertices-2;i++)entity('g'+i,'group');
 const add=(id,from,to,kind,effect,permission)=>edges.push({id,kind,from,to,tenant_id,effect,permission,provenance:{source_id:'s',record_ref:id,observed_at},confidence:{score:0.95,label:'observed',basis:'record'}});
 add('m0','p','g0','member_of','membership',null);add('a0','g0','r','grants','allow','read');
 const n=vertices-3;
 for(let i=0;i<relationships-2;i++){const from=i%n,offset=1+Math.floor(i/n)%(n-1);add('m'+(i+1),'g'+(from+1),'g'+((from+offset)%n+1),'member_of','membership',null);}
 return {schema_version:1,snapshot_id:id,tenant_id,source:{source_id:'s',source_type:'repository_fixture',record_set_id:'c28-v1'},observed_at,entities,relationships:edges};
}
function cgroup(){
 assert.equal(process.platform,'linux','Linux cgroup v2 required');
 const line=readFileSync('/proc/self/cgroup','utf8').split('\n').find(x=>x.startsWith('0::'));assert.ok(line,'cgroup v2 required');
 const path=resolve('/sys/fs/cgroup','.'+line.slice(3));
 assert.ok(path.startsWith('/sys/fs/cgroup/'),'dedicated constrained cgroup required');
 const read=name=>readFileSync(join(path,name),'utf8').trim();
 const [quota,period]=read('cpu.max').split(/\s+/).map(Number);
 const memory=Number(read('memory.max')),swap=Number(read('memory.swap.max'));
 assert.equal(quota/period,2,'exact two CPU quota required');assert.equal(memory,2147483648,'exact 2 GiB cgroup memory required');assert.equal(swap,0,'swap must be disabled');
 const metrics=()=>({memory_current_bytes:Number(read('memory.current')),memory_peak_bytes:Number(read('memory.peak')),memory_events:Object.fromEntries(read('memory.events').split('\n').map(line=>{const [k,v]=line.split(/\s+/);return [k,Number(v)];})),cpu_stat:Object.fromEntries(read('cpu.stat').split('\n').map(line=>{const [k,v]=line.split(/\s+/);return [k,Number(v)];}))});
 return {path,quota,period,memory,swap,metrics};
}
function proc(pid){
 const status=readFileSync('/proc/'+pid+'/status','utf8');
 const stat=readFileSync('/proc/'+pid+'/stat','utf8');const fields=stat.slice(stat.lastIndexOf(')')+2).split(/\s+/);
 const rss=Number(/^VmRSS:\s+(\d+)\s+kB/m.exec(status)?.[1])*1024;
 assert.ok(Number.isFinite(rss));return {rss_bytes:rss,cpu_ticks:Number(fields[11])+Number(fields[12])};
}
async function disk(path){
 let logical=0,allocated=0,files=0;
 async function walk(dir){for(const e of await readdir(dir,{withFileTypes:true})){const p=join(dir,e.name);if(e.isDirectory())await walk(p);else if(e.isFile()){const s=await stat(p);logical+=s.size;allocated+=s.blocks*512;files++;}else throw Error('Unexpected nonregular benchmark storage entry');}}
 await walk(path);return {logical_bytes:logical,allocated_bytes:allocated,files};
}
async function port(excluded){
 const s=createServer();await new Promise((done,fail)=>{s.once('error',fail);s.listen(0,'127.0.0.1',done);});const p=s.address().port;await new Promise((done,fail)=>s.close(e=>e?fail(e):done()));if(excluded.has(p))return port(excluded);excluded.add(p);return p;
}
async function measure(local,cg,fn){
 const pid=local.engineProcess.pid, before={web:proc(process.pid),engine:proc(pid),group:cg.metrics()},start=now();
 const peak={web_rss_bytes:before.web.rss_bytes,engine_rss_bytes:before.engine.rss_bytes,combined_rss_bytes:before.web.rss_bytes+before.engine.rss_bytes,samples:0};
 let sampleError;
 const sample=()=>{try{const web=proc(process.pid),engine=proc(pid);peak.web_rss_bytes=Math.max(peak.web_rss_bytes,web.rss_bytes);peak.engine_rss_bytes=Math.max(peak.engine_rss_bytes,engine.rss_bytes);peak.combined_rss_bytes=Math.max(peak.combined_rss_bytes,web.rss_bytes+engine.rss_bytes);peak.samples++;}catch(e){sampleError=e;}};
 const timer=setInterval(sample,20);
 try{
  const value=await fn();sample();if(sampleError)throw sampleError;
  const after={web:proc(process.pid),engine:proc(pid),group:cg.metrics()},elapsed_ms=now()-start;
  return {value,metrics:{elapsed_ms,peak_sampled_rss:peak,web_cpu_ticks:after.web.cpu_ticks-before.web.cpu_ticks,engine_cpu_ticks:after.engine.cpu_ticks-before.engine.cpu_ticks,cgroup_cpu_usec:after.group.cpu_stat.usage_usec-before.group.cpu_stat.usage_usec,cgroup_memory_peak_bytes:after.group.memory_peak_bytes,memory_events:after.group.memory_events}};
 }finally{clearInterval(timer);}
}
async function request(local,token,path,body,signal){
 const started=now();
 const response=await fetch(local.webAddress+'/api/engine/v1'+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000),cache:'no-store',redirect:'error'});
 const result=await response.json();return {status:response.status,elapsed_ms:now()-started,result};
}
function accepted(r,status=200){assert.equal(r.status,status,JSON.stringify(r.result).slice(0,400));return r.result;}
function checkPath(out,s,summary){
 assert.equal(out.status,'complete');assert.equal(out.authoritative_access_decision,false);assert.equal(out.truncated,false);assert.equal(out.edge_set_hash,summary.edge_set_hash);
 assert.deepEqual(out.paths.map(x=>x.entity_ids),s.expected.paths);assert.deepEqual(out.paths[0].relationship_ids,s.expected.relationship_ids);assert.equal(out.paths[0].confidence,s.expected.confidence);
}
async function saturation(local,token,q){
 // Hold all five real proxy POST slots with bounded, unfinished HTTP bodies.
 // The server's request event proves admission to the actual listener.
 const held=[];let observed=0;
 let resolveSeen;const seen=new Promise(done=>{resolveSeen=done;});
 const listen=req=>{if(req.headers['x-c28-probe']==='held'&&++observed===5)resolveSeen();};
 local.webServer.on('request',listen);
 try{
  for(let i=0;i<5;i++){
   const req=http.request(local.webAddress+'/api/engine/v1/graph/paths',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token,'content-length':'100','x-c28-probe':'held'}});
   req.on('error',()=>{});req.on('response',res=>res.resume());req.write('{');held.push(req);
  }
  await Promise.race([seen,sleep(2000).then(()=>{if(observed!==5)throw Error('Five requests not admitted');})]);
  const busy=await request(local,token,'/graph/paths',q);accepted(busy,429);
  return {admitted:observed,extra_status:busy.status,extra_latency_ms:busy.elapsed_ms,aborted_uploads:held.length};
 }finally{local.webServer.off('request',listen);for(const req of held)req.destroy();}
}
async function cancellation(local,token,q){
 // Observe request arrival and abort its client transport, then verify recovery.
 // Does not claim proof of active Go traversal interrupt propagation.
 const c=new AbortController();let arrived=false;
 const listener=req=>{if(req.headers['x-c28-probe']==='abort'){arrived=true;c.abort();}};
 local.webServer.on('request',listener);
 try{
  await assert.rejects(fetch(local.webAddress+'/api/engine/v1/graph/paths',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token,'x-c28-probe':'abort'},body:JSON.stringify(q),signal:AbortSignal.any([c.signal,AbortSignal.timeout(5000)])}),e=>e.name==='AbortError');
  assert.equal(arrived,true);return {request_arrived:true,client_abort:true,active_engine_interrupt_proven:false};
 }finally{local.webServer.off('request',listener);}
}
async function retryReady(local,token,q){
 for(let i=0;i<20;i++){const res=await request(local,token,'/graph/paths',q);if(res.status===200)return res;assert.equal(res.status,429);await sleep(50);}
 throw Error('Runtime did not recover from load');
}
async function run(output){
 const report={schema_version:1,benchmark:'c28-local-runtime-v1',status:'failed',passed:false,workloads:[],negative:{},limitations:['Synthetic compact graph, one queried two-hop component; not arbitrary topology or concurrent successful throughput.','CPU quota and cgroup memory are enforced; disk is minimum free space, not a disk quota. Sampled process RSS may miss short spikes; cgroup memory peak includes file cache and harness.','Browser client transport abort and queue recovery measured; active engine cancellation separately covered by C14, not proved by this transport test. Browser rendering/Chromium RSS not included.']};
 let dir,local;
 try{
  const raw=await readFile(resolve(root,'tests/scenarios/target-workload.json'));const s=validateScenario(JSON.parse(raw));
  const manifestRaw=await readFile(resolve(root,'tests/fixtures/privattice/C28/manifest.json'));const manifest=JSON.parse(manifestRaw);
  assert.equal(manifest.license,'Apache-2.0');assert.equal(manifest.provenance.contains_real_customer_data,false);assert.equal(manifest.fixtures.length,3);
  const fixtures={};for(const f of manifest.fixtures){assert.match(f.path,/^tests\/fixtures\/privattice\/C28\/snapshot-(?:positive|cycle|branching)\.json$/);const bytes=await readFile(resolve(root,f.path));assert.equal(digest(bytes),f.sha256);JSON.parse(bytes);fixtures[f.id]=f.sha256;}
  report.source={checkout:command('git',['rev-parse','HEAD']),tree:command('git',['rev-parse','HEAD^{tree}']),identity:command('python3',['scripts/source_identity.py']),scenario_sha256:digest(raw),manifest_sha256:digest(manifestRaw),fixtures};
  report.tools={node:process.version,go:command('go',['version']),clock_ticks_per_second:Number(command('getconf',['CLK_TCK']))};
  const cg=cgroup();const fs=await statfs(tmpdir(),{bigint:true});const free=Number(fs.bavail*fs.bsize);
  assert.ok(free>=s.hardware.min_free_disk_bytes,'insufficient free disk');
  report.hardware={kernel:release(),cpu_model:cpus()[0]?.model,logical_cpus:cpus().length,available_parallelism:availableParallelism(),host_ram_bytes:totalmem(),cpu_quota:cg.quota/cg.period,cgroup_memory_bytes:cg.memory,cgroup_swap_bytes:cg.swap,free_disk_bytes:free,gomaxprocs:process.env.GOMAXPROCS};
  assert.equal(process.env.GOMAXPROCS,'2');
  report.baseline_cgroup=cg.metrics();
  await access(resolve(root,'dist/engine/privattice'));await access(resolve(root,'dist/web/index.html'));
  dir=await mkdtemp(join(tmpdir(),'privattice-c28-'));const data=join(dir,'data'),policy=join(dir,'owner.json'),token=randomBytes(32).toString('hex');
  await writeFile(policy,JSON.stringify({schema_version:1,tenant_id:'t',token_sha256:createHash('sha256').update(token).digest('hex'),expires_at:new Date(Date.now()+3600000).toISOString()}),{mode:0o600});
  const used=new Set();const start=async()=>startLocal({root,dataDir:data,privateAuthFile:policy,webPort:await port(used),enginePort:await port(used),stdio:'ignore'});
  const startup=now();local=await start();report.startup_ms=now()-startup;
  assert.equal((await fetch(local.webAddress+'/')).status,200);assert.equal((await fetch(local.webAddress+'/readyz')).status,200);
  let target;
  for(const w of s.workloads){
   const item={id:w.id,vertices:w.vertices,relationships:w.relationships,status:'failed',analyses:[]};report.workloads.push(item);
   const snapshot=generateSnapshot(w.vertices,w.relationships,'c28-'+w.id);item.generated_snapshot_sha256=digest(JSON.stringify(snapshot));item.generated_bytes=Buffer.byteLength(JSON.stringify(snapshot));
   const req={schema_version:1,api_version:'v1',request_id:'c28-'+w.id,snapshot};
   const validation=await measure(local,cg,()=>request(local,token,'/contracts/validate',{...req,operation:'validate_inventory_snapshot'}));
   assert.equal(accepted(validation.value).status,'accepted');item.validation={latency_ms:validation.value.elapsed_ms,...validation.metrics};
   const saved=await measure(local,cg,()=>request(local,token,'/snapshots',req));
   const receipt=accepted(saved.value).result;assert.equal(receipt.persisted,true);assert.ok(saved.value.elapsed_ms<=s.limits.max_commit_ms);item.commit={latency_ms:saved.value.elapsed_ms,...saved.metrics};item.receipt={snapshot_sha256:receipt.snapshot_sha256,revision:receipt.revision,bytes:receipt.bytes};
   const scope={schema_version:1,tenant_id:'t',snapshot_id:snapshot.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};
   const projection=await measure(local,cg,()=>request(local,token,'/graph/projection',scope));const summary=accepted(projection.value).result;
   assert.equal(summary.vertex_count,w.vertices);assert.equal(summary.edge_count,w.relationships);assert.equal(summary.authoritative,false);assert.equal(summary.authorization_decision,false);assert.ok(summary.projection_bytes<=s.limits.max_csr_bytes);
   item.projection={latency_ms:projection.value.elapsed_ms,csr_estimate_bytes:summary.projection_bytes,edge_set_hash:summary.edge_set_hash,...projection.metrics};
   const q={...scope,edge_set_hash:summary.edge_set_hash,query:s.query};
   const before=await readFile(join(data,'manifest.json'));
   for(let i=0;i<s.repetitions;i++){const measured=await measure(local,cg,()=>request(local,token,'/graph/paths',q));checkPath(accepted(measured.value).result,s,summary);assert.ok(measured.value.elapsed_ms<=s.limits.max_analysis_ms);item.analyses.push({latency_ms:measured.value.elapsed_ms,...measured.metrics});}
   assert.deepEqual(await readFile(join(data,'manifest.json')),before);item.disk=await disk(data);item.status='passed';target={scope,q,summary,before};
  }
  const {q,summary,before}=target;
  const over=generateSnapshot(s.overload.vertices,s.overload.relationships,'c28-over-count');
  const overResult=await measure(local,cg,()=>request(local,token,'/snapshots',{schema_version:1,api_version:'v1',request_id:'c28-over',snapshot:over}));
  accepted(overResult.value,422);report.negative.over_count={status:overResult.value.status,...overResult.metrics};
  const invalid=await request(local,token,'/graph/paths',{...q,query:{...q.query,max_paths:101}});accepted(invalid,422);report.negative.over_query={status:invalid.status,latency_ms:invalid.elapsed_ms};
  const unknown=await request(local,token,'/graph/paths',{...q,provider_path:'../../outside'});accepted(unknown,400);report.negative.unknown_provider_path=unknown.status;
  const mixed=await measure(local,cg,()=>Promise.all(Array.from({length:s.overload.parallel_requests},()=>request(local,token,'/graph/paths',q))));
  const statuses=mixed.value.map(x=>x.status);assert.ok(statuses.includes(200)&&statuses.includes(429));assert.ok(statuses.every(x=>x===200||x===429));for(const x of mixed.value.filter(x=>x.status===200))checkPath(x.result.result,s,summary);
  report.negative.parallel={statuses,latencies_ms:mixed.value.map(x=>x.elapsed_ms),...mixed.metrics};
  report.negative.saturation=(await measure(local,cg,()=>saturation(local,token,q))).value;
  checkPath(accepted(await retryReady(local,token,q)).result,s,summary);
  report.negative.cancellation=await cancellation(local,token,q);checkPath(accepted(await retryReady(local,token,q)).result,s,summary);
  assert.deepEqual(await readFile(join(data,'manifest.json')),before);
  const stopped=await local.stop();assert.equal(stopped.unexpected,false);local=undefined;
  const restart=now();local=await start();report.restart_ms=now()-restart;
  const restored=accepted(await request(local,token,'/graph/projection',target.scope)).result;assert.deepEqual(restored,summary);
  checkPath(accepted(await request(local,token,'/graph/paths',q)).result,s,summary);
  assert.deepEqual(await readFile(join(data,'manifest.json')),before);report.restart_verified=true;report.authoritative_inventory_unchanged=true;report.disk=await disk(data);
  report.final_cgroup=cg.metrics();for(const k of ['oom','oom_kill'])assert.equal(report.final_cgroup.memory_events[k],report.baseline_cgroup.memory_events[k]);assert.ok(report.final_cgroup.memory_peak_bytes<=cg.memory);
  report.status='passed';report.passed=true;
 }catch(error){report.error=error instanceof Error?error.message:String(error);process.exitCode=1;}
 finally{try{await local?.stop();}finally{if(dir)await rm(dir,{recursive:true,force:true});}}
 await writeFile(output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify(report,null,2));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(process.argv.length!==3)throw Error('Usage: node scripts/benchmark-local.mjs /absolute/new-evidence.json');
 await run(resolve(process.argv[2]));
}
