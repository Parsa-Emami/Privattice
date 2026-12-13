import {test,expect} from '@playwright/test';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {startLocal} from '../../../scripts/start-local.mjs';
async function freePort(excluded:Set<number>):Promise<number>{const server=createServer();await new Promise<void>((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});const a=server.address();if(!a||typeof a==='string')throw new Error('No port');const port=a.port;await new Promise<void>((ok,fail)=>server.close(e=>e?fail(e):ok()));if(excluded.has(port))return freePort(excluded);excluded.add(port);return port;}
test('C21 keyboard table links each path to durable provenance and partial search coverage',async({page})=>{
 test.skip(process.platform!=='linux','Durable Linux runtime required');test.setTimeout(60000);
 const dir=await mkdtemp(join(tmpdir(),'privattice-c21-browser-'));let local:Awaited<ReturnType<typeof startLocal>>|undefined;
 try{
 const ports=new Set<number>();local=await startLocal({dataDir:join(dir,'data'),webPort:await freePort(ports),enginePort:await freePort(ports),stdio:'ignore'});
 await page.goto(local.webAddress);await expect(page.getByLabel('Engine status')).toContainText('Engine ready');
 const file=page.getByLabel('Choose JSON file');const paths=page.getByRole('region',{name:'Potential access paths'});
 async function save(name:string,change?:(s:any)=>void){
  const snapshot=JSON.parse(await readFile(new URL('../../../tests/fixtures/privattice/C21/'+name+'.json',import.meta.url),'utf8'));change?.(snapshot);
  await file.setInputFiles({name:name+'.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(snapshot))});
  await page.getByRole('button',{name:'Validate snapshot with local engine'}).click();await expect(page.locator('.validation-result')).toContainText('Snapshot valid');
  await page.getByRole('button',{name:'Save validated snapshot locally'}).click();await expect(page.locator('.validation-result').last()).toContainText('Snapshot saved locally');
  await page.getByRole('button',{name:'Build graph projection'}).click();await expect(paths).toBeVisible();
 }
 async function query(source:string,target:string,limit='100'){
  await paths.getByLabel('Source entity ID').fill(source);await paths.getByLabel('Target resource ID').fill(target);await paths.getByLabel('Maximum paths').fill(limit);
  await paths.getByRole('button',{name:'Find potential paths'}).click();
 }
 await save('snapshot-positive');await query('principal:alice','resource:payroll');
 await expect(paths).toContainText('Complete bounded search · 1 potential paths');
 const toggle=paths.getByRole('button',{name:'Keyboard table'});await toggle.focus();await page.keyboard.press('Enter');await expect(toggle).toHaveAttribute('aria-pressed','true');
 const table=paths.getByRole('table');await expect(table.getByRole('row')).toHaveCount(2);await expect(table).toContainText('principal:alice → group:finance → resource:payroll');
 const link=table.getByRole('link',{name:'Path 1 provenance'});await link.focus();await page.keyboard.press('Enter');
 const evidence=paths.getByRole('region',{name:'Path provenance records'}).getByRole('article');await expect(evidence).toBeFocused();await expect(evidence).toContainText('grant:finance-payroll-read');await expect(evidence).toContainText('acl/acl-001');
 const coverage=table.getByRole('link',{name:'Path 1 search coverage'});await coverage.focus();await page.keyboard.press('Enter');await expect(paths.getByRole('region',{name:'Path search coverage'})).toBeFocused();
 await page.setViewportSize({width:375,height:812});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await save('snapshot-branching');await query('principal:brancher','resource:branch-target','1');await expect(paths).toContainText('Partial result — PATH_LIMIT');await expect(paths).toContainText('No absence-of-access conclusion');await paths.getByRole('button',{name:'Keyboard table'}).click();await expect(paths.getByRole('table').getByRole('link',{name:'Path 1 provenance'})).toBeVisible();
 await paths.getByLabel('Maximum depth').fill('7');await expect(paths.getByRole('button',{name:'Find potential paths'})).toBeDisabled();
 await save('snapshot-cycle');await query('group:cycle-a','resource:cycle-report');await expect(paths).toContainText('Complete bounded search · 1 potential paths');await expect(paths).toContainText('Cycle edges ignored');
 await save('snapshot-positive',s=>{s.snapshot_id='snapshot-c21-reordered';s.entities.reverse();s.relationships.reverse()});await query('principal:alice','resource:payroll');await expect(paths).toContainText('principal:alice → group:finance → resource:payroll');
 await save('snapshot-positive',s=>{s.snapshot_id='snapshot-c21-denied';s.relationships[1].effect='deny'});await query('principal:alice','resource:payroll');await expect(paths).toContainText('No potential paths returned');
 }finally{await local?.stop();await rm(dir,{recursive:true,force:true});}
});
