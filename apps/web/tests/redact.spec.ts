import {test,expect} from '@playwright/test';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {startLocal} from '../../../scripts/start-local.mjs';
async function freePort(excluded:Set<number>):Promise<number>{const server=createServer();await new Promise<void>((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});const a=server.address();if(!a||typeof a==='string')throw new Error('No port');const port=a.port;await new Promise<void>((ok,fail)=>server.close(e=>e?fail(e):ok()));if(excluded.has(port))return freePort(excluded);excluded.add(port);return port;}
import {createHash} from 'node:crypto';
test('C25 redacted export preserves aliases and omits identifiers at 360px',async({page})=>{
 test.skip(process.platform!=='linux','Durable Linux runtime required');test.setTimeout(60000);
 const dir=await mkdtemp(join(tmpdir(),'privattice-c25-browser-'));let local:Awaited<ReturnType<typeof startLocal>>|undefined;
 try{
 const ports=new Set<number>();local=await startLocal({dataDir:join(dir,'data'),webPort:await freePort(ports),enginePort:await freePort(ports),stdio:'ignore'});
 await page.setViewportSize({width:360,height:800});await page.goto(local.webAddress);await expect(page.getByLabel('Engine status')).toContainText('Engine ready');
 const paths=page.getByRole('region',{name:'Potential access paths'});const panel=paths.getByRole('region',{name:'Redacted sharing report'});const generate=panel.getByRole('button',{name:'Generate redacted report'});const download=panel.getByRole('button',{name:'Download redacted JSON report'});
 async function query(snapshot:any,source:string,target:string,limit='100'){
  await page.getByLabel('Choose JSON file').setInputFiles({name:'redact.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(snapshot))});
  await page.getByRole('button',{name:'Validate snapshot with local engine'}).click();await expect(page.locator('.validation-result')).toContainText('Snapshot valid');
  await page.getByRole('button',{name:'Save validated snapshot locally'}).click();await expect(page.locator('.validation-result').last()).toContainText('Snapshot saved locally');
  await page.getByRole('button',{name:'Build graph projection'}).click();
  await paths.getByLabel('Source entity ID').fill(source);await paths.getByLabel('Target resource ID').fill(target);await paths.getByLabel('Maximum paths').fill(limit);await paths.getByRole('button',{name:'Find potential paths'}).click();await expect(panel).toBeVisible();
 }
 const snap=JSON.parse(await readFile(new URL('../../../tests/fixtures/privattice/C25/snapshot-positive.json',import.meta.url),'utf8'));
 snap.entities[0].display_name='<script>globalThis.c25Sentinel=true</script>';await query(snap,'principal:alice','resource:payroll');
 await expect(panel).toContainText('No redacted report generated');await generate.focus();await page.keyboard.press('Enter');await expect(panel).toContainText('Complete bounded redacted report');
 await expect(panel.getByRole('table')).toBeVisible();await expect(panel).not.toContainText('principal:alice');expect(await page.evaluate(()=>Object.hasOwn(window,'c25Sentinel'))).toBe(false);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await download.focus();const pending=page.waitForEvent('download');await page.keyboard.press('Enter');const dl=await pending;const file=join(dir,'redacted.json');await dl.saveAs(file);
 const b=JSON.parse(await readFile(file,'utf8'));expect(b.payload_sha256).toBe('sha256:'+createHash('sha256').update(b.payload_json).digest('hex'));const data=JSON.parse(b.payload_json);
 for(const secret of ['principal:alice','resource:payroll','tenant:demo','acl/acl-001','c25Sentinel','display_name','mapping'])expect(b.payload_json).not.toContain(secret);
 const edges=new Map(data.assertions.map((e:any)=>[e.id,e]));for(const [i,id] of data.paths[0].relationship_ids.entries()){const e:any=edges.get(id);expect(e.from).toBe(data.paths[0].entity_ids[i]);expect(e.to).toBe(data.paths[0].entity_ids[i+1]);expect(e.record_ref).toBe(data.paths[0].record_refs[i]);}
 await page.route('**/api/engine/v1/export/redacted',async route=>{await new Promise(resolve=>setTimeout(resolve,300));await route.abort().catch(()=>{});});await generate.click();await panel.getByRole('button',{name:'Cancel redacted report'}).click();await expect(panel).toContainText('Redacted report cancelled');await expect(download).toHaveCount(0);await page.unroute('**/api/engine/v1/export/redacted');
 await paths.getByLabel('Maximum depth').fill('7');await expect(paths.getByRole('button',{name:'Find potential paths'})).toBeDisabled();await expect(panel).toHaveCount(0);
 const branch=JSON.parse(await readFile(new URL('../../../tests/fixtures/privattice/C25/snapshot-branching.json',import.meta.url),'utf8'));await query(branch,'principal:brancher','resource:branch-target','1');await generate.click();await expect(panel).toContainText('Partial redacted report — PATH_LIMIT');
 branch.snapshot_id='snapshot-c25-empty';for(const e of branch.relationships){if(e.kind==='grants')e.effect='deny';}await query(branch,'principal:brancher','resource:branch-target');await generate.click();await expect(panel).toContainText('No potential paths returned; absence of access is not established.');
 await local.stop();local=undefined;await generate.click();await expect(panel.getByRole('alert')).toBeVisible();await expect(download).toHaveCount(0);
 }finally{await local?.stop();await rm(dir,{recursive:true,force:true});}
});
