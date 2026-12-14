import {test,expect} from '@playwright/test';
import {spawn,spawnSync,type ChildProcess} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {writeFileSync,renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {once} from 'node:events';
const root=process.cwd(),base='http://127.0.0.1:4303';
const hash=(b:Buffer|string)=>'sha256:'+createHash('sha256').update(b).digest('hex');
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

test('C36 guide-only user workflow on a separately cloned runtime',async({page})=>{
 const evidence=process.env.C36_BROWSER_EVIDENCE;
 if(!evidence||!process.env.npm_execpath)throw Error('Run through guide onboarding harness');
 const dir=await mkdtemp(join(tmpdir(),'c36-guide-'));
 const data=join(dir,'data'),policy=join(dir,'owner.json');
 const report:any={schema_version:1,passed:false,steps:[],failures:[],restart_verified:false,authority_unchanged:false,negative_cases:[]};
 let child:ChildProcess|undefined,token='',stage='initialization',startTime=performance.now();
 const checkpoint=()=>{report.active_stage=stage;report.elapsed_ms=Math.round(performance.now()-startTime);writeFileSync(evidence+'.tmp',JSON.stringify(report,null,2)+'\n',{mode:0o600});renameSync(evidence+'.tmp',evidence);};
 const mark=(name:string)=>{report.steps.push({id:name,elapsed_ms:Math.round(performance.now()-startTime)});checkpoint();};
 const step=(name:string)=>{stage=name;checkpoint();};
 checkpoint();
 page.setDefaultTimeout(10000);
 page.setDefaultNavigationTimeout(15000);
 const npmArgs=(...args:string[])=>[process.env.npm_execpath!,...args];
 async function start(args:string[],privateMode:boolean){
   if(child)throw Error('Runtime already started');
   child=spawn(process.execPath,npmArgs('start',...args),{cwd:root,detached:true,stdio:'ignore'});
   const end=Date.now()+30000;
   while(Date.now()<end){
     if(child.exitCode!==null||child.signalCode!==null)throw Error('Runtime exited');
     try{const res=await fetch(base+'/readyz',{signal:AbortSignal.timeout(500)});if(res.ok){const j=await res.json();if(j.engineReady===true&&j.storageReady===true&&(!privateMode||j.identityReady===true)&&j.providers==='not_required')return;}}catch{}
     await sleep(100);
   }
   throw Error('Runtime readiness timed out');
 }
 async function stop(){
   if(!child)return;
   const c=child;child=undefined;
   if(c.exitCode===null&&c.signalCode===null){
     const exited=once(c,'exit');
     process.kill(-c.pid!,'SIGINT');
     let timer:ReturnType<typeof setTimeout>|undefined;
     try{await Promise.race([exited,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Shutdown deadline')),8000);})]);}
     catch(e){try{process.kill(-c.pid!,'SIGKILL');}catch{}throw e;}
     finally{if(timer)clearTimeout(timer);}
   }
   for(const port of [4303,4304]){
     let closed=false;
     for(let i=0;i<30;i++){try{await fetch('http://127.0.0.1:'+port+'/healthz',{signal:AbortSignal.timeout(150)});}catch{closed=true;break;}await sleep(100);}
     expect(closed).toBe(true);
   }
 }
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 const file=()=>page.getByLabel('Choose JSON file');
 const paths=()=>page.getByRole('region',{name:'Potential access paths'});
 const graph=()=>page.getByRole('region',{name:'Graph projection'});
 const privateArgs=['--','--data-dir',data,'--private-auth-file',policy];
 const unlock=async()=>{await page.goto(base);await expect(file()).toBeDisabled();await page.getByLabel('Local owner credential').fill(token);await button('Unlock workspace').click();await expect(file()).toBeEnabled();};
 const query=async()=>{await paths().getByLabel('Source entity ID').fill('principal:alice');await paths().getByLabel('Target resource ID').fill('resource:payroll');await button('Find potential paths').click();await expect(paths()).toContainText('Complete bounded search · 1 potential paths');};
 try{
   await page.setViewportSize({width:1280,height:900});
   const expected=JSON.parse(await readFile(join(root,'tests/fixtures/privattice/C36/expected-analysis.json'),'utf8')).expected;
   const positive=join(root,'tests/fixtures/privattice/C34/snapshot-positive.json'),invalid=join(root,'tests/fixtures/privattice/C34/snapshot-invalid.json');
   step('demo');await start([],false);await page.goto(base);await expect(page.getByRole('region',{name:'Runtime diagnostics'})).toContainText('Runtime ready');await stop();mark('demo');
   step('missing provider');
   const config=join(dir,'missing-provider.json');await writeFile(config,JSON.stringify({schema_version:1,bind_address:'127.0.0.1',web_port:4303,engine_port:4304,required_providers:['missing-provider']}));
   const rejected=spawnSync(process.execPath,npmArgs('start','--','--config',config),{cwd:root,encoding:'utf8',timeout:15000});
   expect(rejected.error).toBeUndefined();expect(rejected.status).toBe(1);expect(rejected.stderr).toMatch(/PROVIDER/);report.negative_cases.push('unavailable required provider');
   step('owner');
   const provision=spawnSync(process.execPath,['scripts/private-owner.mjs',policy,'tenant:demo'],{cwd:root,encoding:'utf8',timeout:10000});
   if(provision.status!==0)throw Error('Owner provisioning failed');
   token=provision.stdout.trim().split(' ').at(-1)??'';
   if(!/^[a-f0-9]{64}$/.test(token))throw Error('Invalid credential output');
   expect((await stat(policy)).mode&0o777).toBe(0o600);
   await start(privateArgs,true);await unlock();mark('owner');
   step('diagnostics');await button('Refresh diagnostics').click();await expect(page.getByRole('region',{name:'Runtime diagnostics'})).toContainText('Runtime ready');
   step('invalid: semantic validation');
   await file().setInputFiles(invalid);
   await button('Validate snapshot with local engine').click();
   await expect(page.locator('.validation-result')).toContainText('Snapshot rejected');
   await expect(page.locator('.validation-result')).toContainText('RELATIONSHIP_PROVENANCE_REQUIRED');
   await expect(page.locator('.validation-result')).toContainText('RELATIONSHIP_ENDPOINT_NOT_FOUND');
   await expect(button('Save validated snapshot locally')).toHaveCount(0);
   report.negative_cases.push('invalid inventory');
   step('invalid: strict commit decoder');
   const invalidSnapshot=JSON.parse(await readFile(invalid,'utf8'));
   const denied=await fetch(base+'/api/engine/v1/snapshots',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify({schema_version:1,api_version:'v1',request_id:'c36-invalid-direct',snapshot:invalidSnapshot}),signal:AbortSignal.timeout(10000)});
   expect(denied.status).toBe(400);
   const deniedBody=await denied.json();expect(deniedBody.status).toBe('rejected');expect(deniedBody.result).toBeNull();expect(deniedBody.errors[0].code).toBe('IMPORT_REQUIRED_COLUMN');
   report.validation_rejection_codes=['RELATIONSHIP_PROVENANCE_REQUIRED','RELATIONSHIP_ENDPOINT_NOT_FOUND'];
   report.commit_rejection_code='IMPORT_REQUIRED_COLUMN';
   step('invalid: malformed JSON');
   await file().setInputFiles({name:'malformed.json',mimeType:'application/json',buffer:Buffer.from('{')});
   await expect(page.getByRole('alert').filter({hasText:'Choose a valid JSON document.'})).toBeVisible();await expect(button('Save validated snapshot locally')).toHaveCount(0);
   // The invalid syntax cannot be persisted; the parser may reject before engine validation.
   report.negative_cases.push('malformed JSON');mark('invalid');
   step('import');await file().setInputFiles(positive);await button('Validate snapshot with local engine').click();await expect(page.locator('.validation-result')).toContainText('Snapshot valid');await button('Save validated snapshot locally').click();await expect(page.locator('.validation-result').last()).toContainText('Snapshot saved locally');
   const manifest=await readFile(join(data,'manifest.json'));
   const historyReq={schema_version:1,tenant_id:'tenant:demo',before_revision:0,limit:5};
   const observe=async(path:string,body:any)=>{const res=await fetch(base+'/api/engine/v1'+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});expect(res.status).toBe(200);return res.json();};
   const history=await observe('/inventory/history',historyReq);expect(history.result.entries).toHaveLength(1);const receipt=history.result.entries[0];expect(receipt.snapshot_id).toBe('snapshot-c01-demo-001');mark('import');
   step('paths');await button('Build graph projection').click();await expect(graph()).toContainText(expected.edge_set_hash);await query();mark('paths');
   step('provenance');await button('Keyboard table').click();await expect(paths().getByRole('table')).toContainText('principal:alice → group:finance → resource:payroll');await expect(paths().getByRole('table')).toContainText('Confidence: 0.98');await paths().getByRole('link',{name:'Path 1 provenance',exact:true}).click();const provenance=paths().getByRole('region',{name:'Path provenance records'});await expect(provenance).toContainText('groups/g-001/members/0');await expect(provenance).toContainText('acl/acl-001');await paths().getByRole('link',{name:'Review search coverage'}).first().click();mark('provenance');
   step('simulation');const sim=graph().getByRole('region',{name:'Non-destructive simulation',exact:true});await sim.getByLabel('Simulation source ID').fill('principal:alice');await sim.getByLabel('Relationships to remove (comma-separated)').fill('grant:finance-payroll-read');await button('Simulate removal').click();await expect(sim).toContainText('Lost reachable targets: 1');expect(await readFile(join(data,'manifest.json'))).toEqual(manifest);mark('simulation');
   step('reports: raw');await button('Generate analysis report').click();await expect(button('Download JSON report')).toBeVisible();const [download]=await Promise.all([page.waitForEvent('download',{timeout:10000}),button('Download JSON report').click()]);const raw=join(dir,'report.json');await download.saveAs(raw);const bundle=JSON.parse(await readFile(raw,'utf8'));expect(hash(bundle.payload_json)).toBe(bundle.payload_sha256);expect(JSON.parse(bundle.payload_json).analysis.paths).toEqual(expected.paths);
   step('reports: redacted');await button('Generate redacted report').click();await expect(button('Download redacted JSON report')).toBeVisible();const [redacted]=await Promise.all([page.waitForEvent('download',{timeout:10000}),button('Download redacted JSON report').click()]);const redactedFile=join(dir,'redacted.json');await redacted.saveAs(redactedFile);const redactedBytes=await readFile(redactedFile,'utf8');const redactedBundle=JSON.parse(redactedBytes);expect(hash(redactedBundle.payload_json)).toBe(redactedBundle.payload_sha256);expect(redactedBytes).not.toContain('principal:alice');expect(redactedBytes).not.toContain('acl/acl-001');mark('reports');
   step('rebuild');await button('Discard and rebuild projection').click();await expect(graph()).toContainText(expected.edge_set_hash);await query();expect(await readFile(join(data,'manifest.json'))).toEqual(manifest);mark('rebuild');
   step('outage');await stop();await button('Find potential paths').click();await expect(page.getByRole('region',{name:'Local owner authentication'}).getByRole('alert')).toContainText('Workspace locked');await button('Refresh diagnostics').click();await expect(page.getByRole('region',{name:'Runtime diagnostics'})).toContainText('Diagnostics unavailable');report.negative_cases.push('actual runtime outage');mark('outage');
   step('restart');await start(privateArgs,true);await unlock();const inventory=page.getByRole('region',{name:'Inventory and import history'});await inventory.getByLabel('Inventory tenant ID').fill('tenant:demo');await button('Load import history').click();await expect(inventory).toContainText(receipt.snapshot_sha256);
   const after=await observe('/inventory/history',historyReq);expect(after.result.entries).toEqual(history.result.entries);
   step('restart: repeat negative validation');
   await file().setInputFiles(invalid);
   await button('Validate snapshot with local engine').click();
   await expect(page.locator('.validation-result')).toContainText('RELATIONSHIP_PROVENANCE_REQUIRED');
   await expect(page.locator('.validation-result')).toContainText('RELATIONSHIP_ENDPOINT_NOT_FOUND');
   await expect(button('Save validated snapshot locally')).toHaveCount(0);
   expect(await readFile(join(data,'manifest.json'))).toEqual(manifest);
   report.rejected_after_restart=true;
   step('restart: projection observation');
   const scope={schema_version:1,tenant_id:'tenant:demo',snapshot_id:receipt.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};
   const projection=await observe('/graph/projection',scope);expect(projection.result.edge_set_hash).toBe(expected.edge_set_hash);
   const q=await observe('/graph/paths',{...scope,edge_set_hash:expected.edge_set_hash,query:{source_entity_id:'principal:alice',target_entity_id:'resource:payroll',max_depth:6,max_paths:100,max_expanded_vertices:10000,deadline_ms:2000}});expect(q.result.paths).toEqual(expected.paths);expect(q.result.authoritative_access_decision).toBe(false);
   expect(await readFile(join(data,'manifest.json'))).toEqual(manifest);await stop();mark('restart');
   Object.assign(report,{passed:true,restart_verified:true,authority_unchanged:true,manifest_sha256:hash(manifest),snapshot_sha256:receipt.snapshot_sha256,edge_set_hash:expected.edge_set_hash,report_sha256:bundle.payload_sha256,redacted_report_sha256:hash(redactedBytes),browser_version:page.context().browser()?.version()});
 }catch(error){report.failures.push({stage,code:error instanceof Error&&error.name==='TimeoutError'?'GUIDE_STEP_TIMEOUT':'GUIDE_STEP_FAILED'});checkpoint();throw Error('C36 guide failed at '+stage);}
 finally{try{await stop();}catch{report.passed=false;report.failures.push({stage:'cleanup',code:'RUNTIME_SHUTDOWN_FAILED'});throw Error('C36 runtime shutdown failed');}finally{checkpoint();await rm(dir,{recursive:true,force:true});}}
});
