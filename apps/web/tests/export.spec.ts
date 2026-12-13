import {test,expect} from '@playwright/test';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {startLocal} from '../../../scripts/start-local.mjs';
async function freePort(excluded:Set<number>):Promise<number>{const server=createServer();await new Promise<void>((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});const a=server.address();if(!a||typeof a==='string')throw new Error('No port');const port=a.port;await new Promise<void>((ok,fail)=>server.close(e=>e?fail(e):ok()));if(excluded.has(port))return freePort(excluded);excluded.add(port);return port;}
import {createHash} from 'node:crypto';
test('C23 portable report downloads exact checksummed evidence using keyboard at 360px',async({page})=>{
 test.skip(process.platform!=='linux','Durable Linux runtime required');test.setTimeout(60000);
 const dir=await mkdtemp(join(tmpdir(),'privattice-c23-browser-'));let local:Awaited<ReturnType<typeof startLocal>>|undefined;
 try{
 const ports=new Set<number>();local=await startLocal({dataDir:join(dir,'data'),webPort:await freePort(ports),enginePort:await freePort(ports),stdio:'ignore'});
 await page.setViewportSize({width:360,height:800});await page.goto(local.webAddress);await expect(page.getByLabel('Engine status')).toContainText('Engine ready');
 const snap=JSON.parse(await readFile(new URL('../fixtures/privattice/C23/snapshot-positive.json',import.meta.url),'utf8').catch(()=>readFile(new URL('../../../tests/fixtures/privattice/C23/snapshot-positive.json',import.meta.url),'utf8')));
 const sentinel='<script>globalThis.c23Sentinel=true</script>';snap.entities[0].display_name=sentinel;
 await page.getByLabel('Choose JSON file').setInputFiles({name:'report.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(snap))});
 await page.getByRole('button',{name:'Validate snapshot with local engine'}).click();await expect(page.locator('.validation-result')).toContainText('Snapshot valid');
 await page.getByRole('button',{name:'Save validated snapshot locally'}).click();await expect(page.locator('.validation-result').last()).toContainText('Snapshot saved locally');
 await page.getByRole('button',{name:'Build graph projection'}).click();
 const paths=page.getByRole('region',{name:'Potential access paths'});
 await paths.getByLabel('Source entity ID').fill('principal:alice');await paths.getByLabel('Target resource ID').fill('resource:payroll');await paths.getByRole('button',{name:'Find potential paths'}).click();
 await expect(paths).toContainText('Complete bounded search · 1 potential paths');
 const panel=paths.getByRole('region',{name:'Portable analysis report'});await expect(panel).toContainText('No report generated');
 const generate=panel.getByRole('button',{name:'Generate analysis report'});await generate.focus();await page.keyboard.press('Enter');await expect(panel).toContainText('Complete bounded report');
 await panel.getByText('Included entity labels',{exact:true}).click();await expect(panel).toContainText(sentinel);
 expect(await page.evaluate(()=>Object.hasOwn(window,'c23Sentinel'))).toBe(false);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 const button=panel.getByRole('button',{name:'Download JSON report'});await button.focus();const pending=page.waitForEvent('download');await page.keyboard.press('Enter');const dl=await pending;const target=join(dir,'export.json');await dl.saveAs(target);
 const b=JSON.parse(await readFile(target,'utf8'));expect(b.payload_sha256).toBe('sha256:'+createHash('sha256').update(b.payload_json).digest('hex'));const data=JSON.parse(b.payload_json);expect(data.query.max_depth).toBe(6);expect(data.rules.risk_weight_version).toBe('privattice-risk-v1');expect(data.analysis.paths[0].relationship_ids).toEqual(['membership:alice-finance','grant:finance-payroll-read']);expect(data.authoritative_access_decision).toBe(false);
 // A deliberately delayed browser transport exercises explicit cancellation;
 // durable engine cancellation is separately covered by the Go test.
 await page.route('**/api/engine/v1/export/analysis',async route=>{await new Promise(resolve=>setTimeout(resolve,300));await route.abort().catch(()=>{});});
 await generate.click();await panel.getByRole('button',{name:'Cancel report'}).click();await expect(panel).toContainText('Report generation cancelled');await expect(button).toHaveCount(0);
 await page.unroute('**/api/engine/v1/export/analysis');
 await local.stop();local=undefined;await generate.click();await expect(panel.getByRole('alert')).toBeVisible();await expect(button).toHaveCount(0);
 }finally{await local?.stop();await rm(dir,{recursive:true,force:true});}
});
