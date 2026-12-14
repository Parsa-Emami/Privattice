import { test, expect } from '@playwright/test';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startLocal } from '../../scripts/start-local.mjs';

async function freePort(excluded: Set<number>):Promise<number>{
  const server=createServer();
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();if(!address||typeof address==='string')throw new Error('No port');
  const port=address.port;await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  if(excluded.has(port))return freePort(excluded);excluded.add(port);return port;
}
test('C27 private workspace clears protected data on revoked credential and keeps XSS inert',async({page})=>{
 test.skip(process.platform!=='linux','Linux durable owner boundary required');test.setTimeout(60000);
 const dir=await mkdtemp(join(tmpdir(),'privattice-c27-browser-'));const policy=join(dir,'owner.json');
 const token=randomBytes(32).toString('hex');const next=randomBytes(32).toString('hex');
 const writePolicy=async(credential:string)=>writeFile(policy,JSON.stringify({schema_version:1,tenant_id:'tenant:demo',token_sha256:createHash('sha256').update(credential).digest('hex'),expires_at:new Date(Date.now()+3600000).toISOString()}),{mode:0o600});
 let local:Awaited<ReturnType<typeof startLocal>>|undefined;
 try{
 await writePolicy(token);const ports=new Set<number>();local=await startLocal({dataDir:join(dir,'data'),privateAuthFile:policy,webPort:await freePort(ports),enginePort:await freePort(ports),stdio:'ignore'});
 await page.setViewportSize({width:360,height:800});await page.goto(local.webAddress);
 const auth=page.getByRole('region',{name:'Local owner authentication'}),file=page.getByLabel('Choose JSON file');
 await expect(file).toBeDisabled();await auth.getByLabel('Local owner credential').fill(token);await auth.getByRole('button',{name:'Unlock workspace'}).focus();await page.keyboard.press('Enter');await expect(file).toBeEnabled();
 const snapshot=JSON.parse(await readFile(new URL('../fixtures/privattice/C27/snapshot-positive.json',import.meta.url),'utf8'));const sentinel='<script>globalThis.c27Sentinel=true</script>';snapshot.entities[0].display_name=sentinel;
 await file.setInputFiles({name:'<script>fixture</script>.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(snapshot))});
 await page.getByRole('button',{name:'Validate snapshot with local engine'}).click();await expect(page.locator('.validation-result')).toContainText('Snapshot valid');
 await page.getByRole('button',{name:'Save validated snapshot locally'}).click();await expect(page.locator('.validation-result').last()).toContainText('Snapshot saved locally');
 await page.getByRole('button',{name:'Build graph projection'}).click();
 const paths=page.getByRole('region',{name:'Potential access paths'});await paths.getByLabel('Source entity ID').fill('principal:alice');await paths.getByLabel('Target resource ID').fill('resource:payroll');await paths.getByRole('button',{name:'Find potential paths'}).click();
 const report=paths.getByRole('region',{name:'Portable analysis report'});await report.getByRole('button',{name:'Generate analysis report'}).click();await report.getByText('Included entity labels',{exact:true}).click();await expect(report).toContainText(sentinel);
 expect(await page.evaluate(()=>Object.hasOwn(window,'c27Sentinel'))).toBe(false);
 expect(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.cookie,location.href]))).not.toContain(token);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await writePolicy(next);await report.getByRole('button',{name:'Generate analysis report'}).click();
 await expect(auth.getByRole('alert')).toContainText('Workspace locked');await expect(file).toBeDisabled();await expect(paths).toHaveCount(0);await expect(page.locator('.validation-result')).toHaveCount(0);
 await auth.getByLabel('Local owner credential').fill(token);await auth.getByRole('button',{name:'Unlock workspace'}).click();await expect(auth.getByRole('alert')).toContainText('authentication failed');
 await auth.getByLabel('Local owner credential').fill(next);await auth.getByRole('button',{name:'Unlock workspace'}).click();await expect(file).toBeEnabled();await expect(page.locator('.validation-result')).toHaveCount(0);
 await page.reload();await expect(file).toBeDisabled();
 }finally{await local?.stop();await rm(dir,{recursive:true,force:true});}
});
