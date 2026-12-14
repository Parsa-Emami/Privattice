import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {mkdtemp,readFile,writeFile,rm,rename} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {startLocal,validateLaunchConfig} from '../../scripts/start-local.mjs';
import {createWebServer} from '../../scripts/serve-web.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
async function port(){const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const n=s.address().port;await new Promise(done=>s.close(done));return n;}
test('C29 real engine readiness separates web, storage and identity and retains bounded redacted events',{skip:process.platform!=='linux'},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'privattice-c29-'));const dataDir=join(dir,'data'),policy=join(dir,'owner.json'),secret='C29_SYNTHETIC_SECRET_SENTINEL',token=randomBytes(32).toString('hex');
 const value={schema_version:1,tenant_id:'tenant:demo',token_sha256:createHash('sha256').update(token).digest('hex'),expires_at:new Date(Date.now()+3600000).toISOString()};
 const config=JSON.parse(await readFile(resolve(root,'ops/web/runtime-config.json'),'utf8'));let local,proxy;
 try{
  const manifest=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C29/manifest.json'),'utf8'));for(const f of manifest.fixtures){const raw=await readFile(resolve(root,f.path));assert.equal('sha256:'+createHash('sha256').update(raw).digest('hex'),f.sha256);JSON.parse(raw);}
  await writeFile(policy,JSON.stringify(value),{mode:0o600});
  const start=async()=>{const webPort=await port();let enginePort=await port();while(enginePort===webPort)enginePort=await port();return startLocal({root,dataDir,privateAuthFile:policy,webPort,enginePort,stdio:'ignore'});};
  local=await start();
  proxy=createWebServer({root:resolve(root,'dist/web'),config,projectId:'privattice',engineUrl:local.engineAddress});proxy.listen(0,'127.0.0.1');await once(proxy,'listening');const base='http://127.0.0.1:'+proxy.address().port;
  const check=async(status)=>{const res=await fetch(base+'/api/diagnostics');assert.equal(res.status,status);assert.equal(res.headers.get('cache-control'),'no-store');const text=await res.text();assert.ok(!text.includes(secret)&&!text.includes(token)&&!text.includes(dataDir)&&!text.includes(value.token_sha256));const d=JSON.parse(text);assert.ok(d.recentEvents.length<=32);return d;};
  const healthy=await check(200);assert.equal(healthy.engineReady,true);assert.equal(healthy.storageReady,true);assert.equal(healthy.identityReady,true);assert.equal(healthy.providers,'not_required');assert.equal(healthy.domainReady,false);
  const snapshot=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C29/snapshot-positive.json'),'utf8'));snapshot.entities[0].display_name=secret;
  const body={schema_version:1,api_version:'v1',request_id:'c29-positive',snapshot};
  const post=(body,credential=token)=>fetch(base+'/api/engine/v1/snapshots',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+credential},body});
  const committed=await post(JSON.stringify(body));assert.equal(committed.status,200);const receipt=(await committed.json()).result;
  const original=await readFile(join(dataDir,'manifest.json'));
  assert.ok([400,422].includes((await post('{'+secret)).status));
  for(let i=0;i<40;i++)assert.equal((await post(JSON.stringify(body),'0'.repeat(64))).status,401);
  const bounded=await check(200);assert.equal(bounded.recentEvents.length,32);assert.ok(bounded.recentEvents.every(x=>x==='REQUEST_REJECTED'));
  await rename(policy,policy+'.saved');const identity=await check(503);assert.equal(identity.engineReady,true);assert.equal(identity.storageReady,true);assert.equal(identity.identityReady,false);assert.equal((await fetch(base+'/healthz')).status,200);assert.equal((await fetch(base+'/readyz')).status,503);await rename(policy+'.saved',policy);
  await rename(join(dataDir,'manifest.json'),join(dataDir,'manifest.saved'));const storage=await check(503);assert.equal(storage.engineReady,true);assert.equal(storage.storageReady,false);await rename(join(dataDir,'manifest.saved'),join(dataDir,'manifest.json'));await check(200);
  assert.deepEqual(await readFile(join(dataDir,'manifest.json')),original);
  await local.stop();local=undefined;const down=await check(503);assert.equal(down.webReady,true);assert.equal(down.engineReady,false);assert.equal(down.storageReady,false);
  local=await start();const again=await fetch(local.webAddress+'/api/diagnostics').then(x=>x.json());assert.equal(again.storageReady,true);assert.equal(again.identityReady,true);
  const replay=await fetch(local.webAddress+'/api/engine/v1/snapshots',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body)});assert.equal(replay.status,200);assert.equal((await replay.json()).result.snapshot_sha256,receipt.snapshot_sha256);assert.deepEqual(await readFile(join(dataDir,'manifest.json')),original);
  assert.throws(()=>validateLaunchConfig({schema_version:1,bind_address:'127.0.0.1',web_port:4303,engine_port:4304,required_providers:['unavailable']}),e=>e.code==='REQUIRED_PROVIDER_UNAVAILABLE');
 }finally{await local?.stop();if(proxy){proxy.closeAllConnections();await new Promise(done=>proxy.close(done));}await rm(dir,{recursive:true,force:true});}
});
test('C29 web-only readiness never claims engine or storage',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'privattice-c29-web-'));await writeFile(join(dir,'index.html'),'workspace');const s=createWebServer({root:dir,config:{projectId:'test-project',apiBasePath:'/api',engineEnabled:false,maxPreviewBytes:1024},projectId:'test-project'});s.listen(0,'127.0.0.1');await once(s,'listening');try{const base='http://127.0.0.1:'+s.address().port;const d=await fetch(base+'/api/diagnostics').then(x=>x.json());assert.equal(d.webReady,true);assert.equal(d.engineState,'not_configured');assert.equal(d.engineReady,false);assert.equal(d.storageReady,false);await rm(join(dir,'index.html'));assert.equal((await fetch(base+'/api/diagnostics')).status,503);}finally{s.closeAllConnections();await new Promise(done=>s.close(done));await rm(dir,{recursive:true,force:true});}
});
