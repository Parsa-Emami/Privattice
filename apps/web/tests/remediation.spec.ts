import {test,expect} from '@playwright/test';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {startLocal} from '../../../scripts/start-local.mjs';
async function freePort(excluded:Set<number>):Promise<number>{const server=createServer();await new Promise<void>((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});const a=server.address();if(!a||typeof a==='string')throw new Error('No port');const port=a.port;await new Promise<void>((ok,fail)=>server.close(e=>e?fail(e):ok()));if(excluded.has(port))return freePort(excluded);excluded.add(port);return port;}
test('C22 remediation distinguishes saved facts and hypothetical effects on a real engine',async({page})=>{
 test.skip(process.platform!=='linux','Durable Linux runtime required');test.setTimeout(60000);
 const dir=await mkdtemp(join(tmpdir(),'privattice-c22-browser-'));let local:Awaited<ReturnType<typeof startLocal>>|undefined;
 try{
 const ports=new Set<number>();local=await startLocal({dataDir:join(dir,'data'),webPort:await freePort(ports),enginePort:await freePort(ports),stdio:'ignore'});
 await page.goto(local.webAddress);await expect(page.getByLabel('Engine status')).toContainText('Engine ready');
 const file=page.getByLabel('Choose JSON file');const panel=page.getByRole('region',{name:'Non-destructive simulation'});
 const impact=panel.getByRole('region',{name:'Hypothetical impact'});
 const manifest=()=>readFile(join(dir,'data','manifest.json'),'utf8');
 async function save(name:string,change?:(s:any)=>void){
  const snapshot=JSON.parse(await readFile(new URL('../../../tests/fixtures/privattice/C22/'+name+'.json',import.meta.url),'utf8'));change?.(snapshot);
  await file.setInputFiles({name:name+'.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(snapshot))});
  await page.getByRole('button',{name:'Validate snapshot with local engine'}).click();await expect(page.locator('.validation-result')).toContainText('Snapshot valid');
  await page.getByRole('button',{name:'Save validated snapshot locally'}).click();await expect(page.locator('.validation-result').last()).toContainText('Snapshot saved locally');
  await page.getByRole('button',{name:'Build graph projection'}).click();await expect(panel).toBeVisible();
 }
 async function simulate(source:string,ids:string,expansions='10000'){
  await panel.getByLabel('Simulation source ID').fill(source);await panel.getByLabel('Relationships to remove (comma-separated)').fill(ids);await panel.getByLabel('Simulation expansions per pass').fill(expansions);
  await panel.getByRole('button',{name:'Simulate removal'}).click();
 }
 await save('snapshot-positive');const before=await manifest();
 await simulate('principal:alice','grant:finance-payroll-read');await expect(panel).toContainText('Complete simulation');
 await expect(panel.getByRole('region',{name:'Observed inventory facts'})).toContainText('3 recorded entities · 2 recorded relationships');
 await expect(panel.getByRole('region',{name:'Hypothetical change'})).toContainText('not applied');
 await expect(panel.getByRole('region',{name:'Baseline analysis — inventory-derived'})).toContainText('resource:payroll');
 await expect(panel.getByRole('region',{name:'Projected analysis — hypothetical'})).toContainText('After: 0 hypothetical reachable targets');
 await expect(impact).toContainText('Lost reachable targets: 1');await expect(impact).toContainText('resource:payroll');
 await expect(panel).toContainText('sha256:dd68ba489597954ecb6f5145841aeffb95481dfcc5f5433659b3cb962e34ac5a');expect(await manifest()).toBe(before);
 await page.setViewportSize({width:375,height:812});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await simulate('principal:alice','grant:finance-payroll-read','1');await expect(panel).toContainText('Partial simulation — EXPANSION_LIMIT');await expect(impact).toContainText('Changed targets unknown');await expect(impact).not.toContainText('Lost reachable targets:');
 await panel.getByLabel('Relationships to remove (comma-separated)').fill('grant:finance-payroll-read,grant:finance-payroll-read');await expect(panel.getByRole('button',{name:'Simulate removal'})).toBeDisabled();await expect(impact).toHaveCount(0);
 await simulate('principal:alice','missing:relationship');await expect(panel.getByRole('alert')).toContainText('SIMULATION_RELATIONSHIP_NOT_FOUND');expect(await manifest()).toBe(before);
 await save('snapshot-branching');const branchBefore=await manifest();
 await simulate('principal:brancher','grant:branch-a');await expect(impact).toContainText('Lost reachable targets: 0');await expect(impact).toContainText('Retained reachable targets: 1');
 await simulate('principal:brancher','grant:branch-c,grant:branch-a,grant:branch-b');await expect(impact).toContainText('Lost reachable targets: 1');await expect(impact).toContainText('resource:branch-target');expect(await manifest()).toBe(branchBefore);
 await save('snapshot-cycle');await simulate('group:cycle-a','grant:cycle-report');await expect(impact).toContainText('resource:cycle-report');
 await save('snapshot-positive',s=>{s.snapshot_id='snapshot-c22-reorder';s.entities.reverse();s.relationships.reverse()});await simulate('principal:alice','grant:finance-payroll-read');await expect(impact).toContainText('Lost reachable targets: 1');await expect(panel).toContainText('sha256:dd68ba489597954ecb6f5145841aeffb95481dfcc5f5433659b3cb962e34ac5a');
 await save('snapshot-positive',s=>{s.snapshot_id='snapshot-c22-deny';s.relationships[1].effect='deny'});await simulate('principal:alice','grant:finance-payroll-read');await expect(impact).toContainText('Lost reachable targets: 0');await expect(panel.getByRole('region',{name:'Baseline analysis — inventory-derived'})).toContainText('Before: 0 inventory-derived reachable targets');
 }finally{await local?.stop();await rm(dir,{recursive:true,force:true});}
});
