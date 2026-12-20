import {test,expect,type Locator} from '@playwright/test';
import {spawn,execFileSync,type ChildProcess} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {validateLaunchConfig} from '../../scripts/start-local.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const fixtureDir=join(root,'tests/fixtures/privattice/C34');
const sleep=(ms:number)=>new Promise(done=>setTimeout(done,ms));
async function activate(button:Locator){await expect(button).toBeEnabled();await button.focus();await expect(button).toBeFocused();await button.press('Enter');}
async function port(){const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const a=s.address();if(!a||typeof a==='string')throw Error('port');const n=a.port;await new Promise<void>(done=>s.close(()=>done()));return n;}
test('C34 public guide keyboard walkthrough and failures at 360px',async({page},info)=>{
 const width=360;
 test.skip(process.platform!=='linux','Supported Linux profile required');test.setTimeout(120000);
 const dir=await mkdtemp(join(tmpdir(),'privattice-c34-'));const data=join(dir,'data'),policy=join(dir,'owner.json');let token='';
 let child:ChildProcess|undefined,base='',enginePort=0,webPort=0;
 async function start(){
  webPort=await port();enginePort=await port();while(webPort===enginePort)enginePort=await port();
  base='http://127.0.0.1:'+webPort;
  child=spawn(process.execPath,[process.env.npm_execpath||'','start','--','--port',String(webPort),'--engine-port',String(enginePort),'--data-dir',data,'--private-auth-file',policy],{cwd:root,detached:true,stdio:'ignore'});
  const deadline=Date.now()+30000;
  while(Date.now()<deadline){if(child.exitCode!==null||child.signalCode!==null)throw Error('private npm start exited');try{const res=await fetch(base+'/readyz',{signal:AbortSignal.timeout(500)});if(res.ok){const d=await res.json();if(d.engineReady===true&&d.storageReady===true&&d.identityReady===true&&d.providers==='not_required')return;}}catch{}await sleep(100);}
  throw Error('private runtime not ready');
 }
 async function stop(){
  if(!child)return;const c=child;child=undefined;
  if(c.exitCode===null&&c.signalCode===null){const exited=once(c,'exit');try{process.kill(-c.pid!,'SIGTERM');}catch{}await Promise.race([exited,sleep(8000).then(()=>{if(c.exitCode===null&&c.signalCode===null){try{process.kill(-c.pid!,'SIGKILL');}catch{}throw Error('shutdown deadline');}})]);}
  for(const p of [webPort,enginePort]){let closed=false;for(let i=0;i<30;i++){try{await fetch('http://127.0.0.1:'+p+'/healthz',{signal:AbortSignal.timeout(150)});}catch{closed=true;break;}await sleep(100);}expect(closed).toBe(true);}
 }
 const digest=(raw:Buffer|string)=>'sha256:'+createHash('sha256').update(raw).digest('hex');
 const load=async(name:string)=>JSON.parse(await readFile(join(fixtureDir,name+'.json'),'utf8'));
 try{
  const guide=await readFile(join(root,'docs/release/USER_GUIDE.md'),'utf8');
  for(const instruction of ['npm run setup','npm run doctor','npm start -- --data-dir "$work/data" --private-auth-file "$work/owner.json"','node scripts/private-owner.mjs "$work/owner.json" tenant:demo','Choose JSON file','Validate snapshot with local engine','Save validated snapshot locally','Build graph projection','Find potential paths','Keyboard table','Path 1 provenance','Simulate removal','Generate analysis report','Download JSON report','Generate redacted report','Discard and rebuild projection','Load import history','Cancel path query','Refresh diagnostics'])expect(guide).toContain(instruction);
  const scenario=JSON.parse(await readFile(join(root,'tests/scenarios/clone-to-value.json'),'utf8'));expect(scenario.c30_acceptance.steps).toEqual(['S01','S02','S03','S04','S05','S06']);expect(scenario.c30_acceptance.required_providers).toEqual([]);
  const manifest=await load('manifest');expect(manifest.provenance.contains_real_customer_data).toBe(false);expect(manifest.provenance.license).toBe('Apache-2.0');expect(manifest.fixtures.length).toBe(9);
  for(const f of manifest.fixtures){expect(f.path).toBe('tests/fixtures/privattice/C34/'+f.id+'.json');expect(digest(await readFile(join(root,f.path)))).toBe(f.sha256);}
  await expect(access(join(dir,'missing-engine'))).rejects.toThrow();
  expect(()=>validateLaunchConfig({schema_version:1,bind_address:'127.0.0.1',web_port:4303,engine_port:4304,required_providers:['missing-provider']})).toThrow(/provider/i);
  const provision=execFileSync(process.execPath,['scripts/private-owner.mjs',policy,'tenant:demo'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  token=provision.trim().split(' ').at(-1)??'';expect(token).toMatch(/^[a-f0-9]{64}$/);
  const owner=JSON.parse(await readFile(policy,'utf8'));expect(owner.tenant_id).toBe('tenant:demo');expect(owner.token_sha256).toBe(createHash('sha256').update(token).digest('hex'));
  await start();
  const post=async(path:string,body:any,credential=token)=>{const res=await fetch(base+'/api/engine/v1'+path,{method:'POST',headers:{'content-type':'application/json',...(credential?{authorization:'Bearer '+credential}:{})},body:typeof body==='string'?body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});return {status:res.status,body:await res.json()};};
  const request=(snapshot:any,id:string)=>({schema_version:1,api_version:'v1',request_id:id,snapshot});
  const snapshot=await load('snapshot-positive'),invalid=await load('snapshot-invalid'),expected=(await load('expected-analysis')).expected;
  const sentinel='<script>globalThis.c34Sentinel=true</script>';snapshot.entities[0].display_name=sentinel;
  expect((await post('/snapshots',request(snapshot,'c34-no-auth'),'' )).status).toBe(401);
  const missing=await post('/snapshots',request(invalid,'c34-invalid'));expect(missing.status).toBe(400);expect(missing.body.errors[0].code).toBe('IMPORT_REQUIRED_COLUMN');
  const dangling=structuredClone(snapshot);dangling.snapshot_id='c34-dangling';dangling.relationships[1].to='resource:missing';const rejected=await post('/snapshots',request(dangling,'c34-dangling'));expect(rejected.status).toBe(422);expect(rejected.body.errors.map((e:any)=>e.code)).toContain('RELATIONSHIP_ENDPOINT_NOT_FOUND');
  expect([400,422]).toContain((await post('/snapshots','{')).status);
  const foreign=structuredClone(snapshot);foreign.tenant_id='tenant:other';for(const e of [...foreign.entities,...foreign.relationships])e.tenant_id='tenant:other';
  expect((await post('/snapshots',request(foreign,'c34-foreign'))).status).toBe(403);
  const historyReq={schema_version:1,tenant_id:'tenant:demo',before_revision:0,limit:5};
  const empty=await post('/inventory/history',historyReq);expect(empty.status).toBe(200);expect(empty.body.result.entries).toEqual([]);
  const unlock=async()=>{await page.goto(base);const auth=page.getByRole('region',{name:'Local owner authentication'});await expect(page.getByLabel('Choose JSON file')).toBeDisabled();await auth.getByLabel('Local owner credential').fill(token);await activate(auth.getByRole('button',{name:'Unlock workspace'}));await expect(page.getByLabel('Choose JSON file')).toBeEnabled();};
  await unlock();await page.setViewportSize({width,height:812});
  const diag=page.getByRole('region',{name:'Runtime diagnostics'});await expect(diag).toContainText('Runtime ready');
  const file=page.getByLabel('Choose JSON file');await file.setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(invalid))});
  await activate(page.getByRole('button',{name:'Validate snapshot with local engine'}));await expect(page.locator('.validation-result')).toContainText('Snapshot rejected');await expect(page.getByRole('button',{name:'Save validated snapshot locally'})).toHaveCount(0);
  await file.setInputFiles({name:'positive.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(snapshot))});
  await activate(page.getByRole('button',{name:'Validate snapshot with local engine'}));await expect(page.locator('.validation-result')).toContainText('Snapshot valid');
  await activate(page.getByRole('button',{name:'Save validated snapshot locally'}));await expect(page.locator('.validation-result').last()).toContainText('Snapshot saved locally');
  const history=await post('/inventory/history',historyReq);expect(history.status).toBe(200);expect(history.body.result.entries).toHaveLength(1);const receipt=history.body.result.entries[0];expect(receipt.snapshot_id).toBe(snapshot.snapshot_id);
  const scope={schema_version:1,tenant_id:snapshot.tenant_id,snapshot_id:snapshot.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};
  const original=await readFile(join(data,'manifest.json'));
  await activate(page.getByRole('button',{name:'Build graph projection'}));const graph=page.getByRole('region',{name:'Graph projection'});await expect(graph).toContainText(expected.edge_set_hash);
  const paths=page.getByRole('region',{name:'Potential access paths'});await paths.getByLabel('Source entity ID').fill('principal:alice');await paths.getByLabel('Target resource ID').fill('resource:payroll');await activate(paths.getByRole('button',{name:'Find potential paths'}));await expect(paths).toContainText('Complete bounded search · 1 potential paths');
  await expect(paths.getByRole('button',{name:'Path cards'})).toHaveAttribute('aria-pressed','true');
  const toggle=paths.getByRole('button',{name:'Keyboard table'});await toggle.focus();await expect(toggle).toBeFocused();await page.keyboard.press('Enter');await expect(toggle).toHaveAttribute('aria-pressed','true');const table=paths.getByRole('table');await expect(table).toContainText('principal:alice → group:finance → resource:payroll');await table.getByRole('link',{name:'Path 1 provenance'}).focus();await page.keyboard.press('Enter');await expect(paths.getByRole('region',{name:'Path provenance records'})).toContainText('acl/acl-001');
  await expect(paths.getByRole('region',{name:'Path provenance records'}).locator('article').first()).toBeFocused();
  await activate(paths.getByRole('link',{name:'Review search coverage'}).first());await expect(paths.getByRole('region',{name:'Path search coverage'})).toBeFocused();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const q={...scope,edge_set_hash:expected.edge_set_hash,query:{... (await load('expected-analysis')).query,max_expanded_vertices:10000}};
  const query=await post('/graph/paths',q);expect(query.status).toBe(200);expect(query.body.result.paths).toEqual(expected.paths);expect(query.body.result.authoritative_access_decision).toBe(false);
  expect((await post('/graph/paths',{...q,query:{...q.query,max_paths:101}})).status).toBe(422);
  const report=paths.getByRole('region',{name:'Portable analysis report'});await activate(report.getByRole('button',{name:'Generate analysis report'}));await expect(report).toContainText('Complete bounded report');
  await report.getByText('Included entity labels',{exact:true}).press('Enter');await expect(report).toContainText(sentinel);expect(await page.evaluate(()=>Object.hasOwn(window,'c34Sentinel'))).toBe(false);
  const downloading=page.waitForEvent('download');await activate(report.getByRole('button',{name:'Download JSON report'}));const downloaded=await downloading;const reportFile=join(dir,'analysis.json');await downloaded.saveAs(reportFile);const bundle=JSON.parse(await readFile(reportFile,'utf8'));expect(digest(bundle.payload_json)).toBe(bundle.payload_sha256);expect(JSON.parse(bundle.payload_json).analysis.paths).toEqual(expected.paths);
  const redacted=paths.getByRole('region',{name:'Redacted sharing report'});await activate(redacted.getByRole('button',{name:'Generate redacted report'}));await expect(redacted).toContainText('Complete bounded redacted report');
  const panel=page.getByRole('region',{name:'Non-destructive simulation'});await panel.getByLabel('Simulation source ID').fill('principal:alice');await panel.getByLabel('Relationships to remove (comma-separated)').fill('grant:finance-payroll-read');await activate(panel.getByRole('button',{name:'Simulate removal'}));await expect(panel.getByRole('region',{name:'Hypothetical impact'})).toContainText('Lost reachable targets: 1');
  expect(await readFile(join(data,'manifest.json'))).toEqual(original);
  await activate(graph.getByRole('button',{name:'Discard and rebuild projection'}));await expect(graph).toContainText(expected.edge_set_hash);
  const p=await post('/graph/projection',scope);expect(p.status).toBe(200);const ticket={...scope,edge_set_hash:expected.edge_set_hash,rebuild_ticket:p.body.rebuild_ticket};const rebuilt=await post('/graph/rebuild',ticket);expect(rebuilt.status).toBe(200);expect(rebuilt.body.result.edge_set_hash).toBe(expected.edge_set_hash);expect((await post('/graph/rebuild',ticket)).status).toBe(403);
  expect(await readFile(join(data,'manifest.json'))).toEqual(original);
  // Rebuilding deliberately unmounts the previous projection and clears query fields.
  await paths.getByLabel('Source entity ID').fill('principal:alice');await paths.getByLabel('Target resource ID').fill('resource:payroll');
  // Interrupt an actual browser request at the transport boundary, not a fake successful result.
  let arrived!:()=>void;const seen=new Promise<void>(done=>{arrived=done;});
  let release!:()=>void;const wait=new Promise<void>(done=>{release=done;});
  const routePattern='**/api/engine/v1/graph/paths';
  await page.route(routePattern,async route=>{arrived();await wait;await route.abort().catch(()=>{});});
  await activate(paths.getByRole('button',{name:'Find potential paths'}));await seen;
  await activate(paths.getByRole('button',{name:'Cancel path query'}));release();await page.unrouteAll({behavior:'wait'});await expect(paths.getByRole('alert')).toContainText('Query cancelled');
  await expect(paths.getByRole('region',{name:'Portable analysis report'})).toHaveCount(0);
  await activate(paths.getByRole('button',{name:'Find potential paths'}));await expect(paths).toContainText('Complete bounded search · 1 potential paths');
  // Stop both real listeners: this is an actual runtime outage, not a mock provider.
  await stop();await activate(paths.getByRole('button',{name:'Find potential paths'}));
  const auth=page.getByRole('region',{name:'Local owner authentication'});await expect(auth.getByRole('alert')).toContainText('Workspace locked');await expect(page.getByLabel('Choose JSON file')).toBeDisabled();await expect(paths).toHaveCount(0);
  await activate(diag.getByRole('button',{name:'Refresh diagnostics'}));await expect(diag).toContainText('Diagnostics unavailable');
  await start();await unlock();
  const inventory=page.getByRole('region',{name:'Inventory and import history'});await inventory.getByLabel('Inventory tenant ID').fill('tenant:demo');await activate(inventory.getByRole('button',{name:'Load import history'}));await expect(inventory).toContainText(receipt.snapshot_sha256);
  const restored=await post('/graph/projection',scope);expect(restored.status).toBe(200);expect(restored.body.result.edge_set_hash).toBe(expected.edge_set_hash);const after=await post('/graph/paths',q);expect(after.body.result.paths).toEqual(expected.paths);expect(await readFile(join(data,'manifest.json'))).toEqual(original);
  for(const [name,src,target,max,status] of [['snapshot-cycle','group:cycle-a','resource:cycle-report',100,'complete'],['snapshot-branching','principal:brancher','resource:branch-target',1,'partial']] as const){
   const s=await load(name),c=await post('/snapshots',request(s,'c34-'+name));expect(c.status).toBe(200);const sc={schema_version:1,tenant_id:s.tenant_id,snapshot_id:s.snapshot_id,snapshot_sha256:c.body.result.snapshot_sha256};const pr=await post('/graph/projection',sc);expect(pr.status).toBe(200);const out=await post('/graph/paths',{...sc,edge_set_hash:pr.body.result.edge_set_hash,query:{source_entity_id:src,target_entity_id:target,max_depth:6,max_paths:max,max_expanded_vertices:10000,deadline_ms:2000}});expect(out.status).toBe(200);expect(out.body.result.status).toBe(status);expect(out.body.result.paths).toHaveLength(1);if(status==='partial')expect(out.body.result.truncation_reason).toBe('PATH_LIMIT');else expect(out.body.result.cycle_edges_ignored_for_revisit.length).toBeGreaterThan(0);
  }
  // Empty graph result is not absence of access; use actual denied assertions.
  const denied=structuredClone(snapshot);denied.snapshot_id='c34-empty';for(const e of denied.relationships)if(e.kind==='grants')e.effect='deny';
  await page.getByLabel('Choose JSON file').setInputFiles({name:'empty-path.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(denied))});
  await activate(page.getByRole('button',{name:'Validate snapshot with local engine'}));await expect(page.locator('.validation-result')).toContainText('Snapshot valid');
  await activate(page.getByRole('button',{name:'Save validated snapshot locally'}));await expect(page.locator('.validation-result').last()).toContainText('Snapshot saved locally');
  await activate(page.getByRole('button',{name:'Build graph projection'}));
  await paths.getByLabel('Source entity ID').fill('principal:alice');await paths.getByLabel('Target resource ID').fill('resource:payroll');await activate(paths.getByRole('button',{name:'Find potential paths'}));await expect(paths).toContainText('No potential paths returned by this search.');
  await activate(paths.getByRole('button',{name:'Keyboard table'}));await expect(paths).toContainText('No potential paths returned by this search.');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await stop();await info.attach('c34-observed.json',{body:JSON.stringify({schema_version:1,passed:true,guide:'docs/release/USER_GUIDE.md',viewport_width:width,keyboard:true,html_sentinel_inert:true,owner_cli:true,transport_cancel:true,runtime_outage:true,empty_paths:true,steps:scenario.c30_acceptance.steps,negative_cases:scenario.c30_acceptance.negative_cases,snapshot_sha256:receipt.snapshot_sha256,edge_set_hash:expected.edge_set_hash,report_sha256:bundle.payload_sha256,restart_verified:true,authority_unchanged:true,fixture_hashes:Object.fromEntries(manifest.fixtures.map((x:any)=>[x.id,x.sha256]))}),contentType:'application/json'});
 }finally{try{await stop();}finally{await rm(dir,{recursive:true,force:true});}}
});
