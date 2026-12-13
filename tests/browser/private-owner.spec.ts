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
test('C19 private workspace unlocks only with owner credential and clears on lock',async({page})=>{
  test.skip(process.platform!=='linux','Private durable runtime is Linux-only');
  test.setTimeout(60000);
  const dir=await mkdtemp(join(tmpdir(),'privattice-private-browser-'));
  const token=randomBytes(32).toString('hex');
  const policy=join(dir,'owner.json');
  await writeFile(policy,JSON.stringify({schema_version:1,tenant_id:'tenant:demo',token_sha256:createHash('sha256').update(token).digest('hex'),expires_at:new Date(Date.now()+3600000).toISOString()}),{mode:0o600});
  let local:Awaited<ReturnType<typeof startLocal>>|undefined;
  try{
    const ports=new Set<number>();
    local=await startLocal({dataDir:join(dir,'data'),privateAuthFile:policy,webPort:await freePort(ports),enginePort:await freePort(ports),stdio:'ignore'});
    await page.goto(local.webAddress);
    const panel=page.getByRole('region',{name:'Local owner authentication'});
    const file=page.getByLabel('Choose JSON file');
    await expect(panel).toBeVisible();await expect(file).toBeDisabled();
    await panel.getByLabel('Local owner credential').fill('0'.repeat(64));
    await panel.getByRole('button',{name:'Unlock workspace'}).click();
    await expect(panel.getByRole('alert')).toContainText('authentication failed');
    await expect(file).toBeDisabled();
    await panel.getByLabel('Local owner credential').fill(token);
    await panel.getByRole('button',{name:'Unlock workspace'}).click();
    await expect(file).toBeEnabled();
    const snapshot=await readFile(new URL('../fixtures/privattice/C19/snapshot-positive.json',import.meta.url));
    await file.setInputFiles({name:'private-fixture.json',mimeType:'application/json',buffer:snapshot});
    await page.getByRole('button',{name:'Validate snapshot with local engine'}).click();
    await expect(page.locator('.validation-result')).toContainText('Snapshot valid');
    await page.getByRole('button',{name:'Save validated snapshot locally'}).click();
    await expect(page.locator('.validation-result').last()).toContainText('Snapshot saved locally');
    expect(await page.evaluate(()=>({local:JSON.stringify(localStorage),session:JSON.stringify(sessionStorage),cookies:document.cookie,location:location.href}))).not.toEqual(null);
    const browserState=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.cookie,location.href]));
    expect(browserState.includes(token)).toBe(false);
    await panel.getByRole('button',{name:'Lock workspace'}).click();
    await expect(file).toBeDisabled();await expect(page.locator('.validation-result')).toHaveCount(0);
    await page.reload();await expect(panel).toBeVisible();await expect(file).toBeDisabled();
  }finally{await local?.stop();await rm(dir,{recursive:true,force:true});}
});
