import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm,mkdir,symlink,readdir} from 'node:fs/promises';
import {createServer} from 'node:net';
import {request as httpRequest} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {startLocal,validateLaunchConfig} from '../../scripts/start-local.mjs';
import {createWebServer} from '../../scripts/serve-web.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const sha=b=>'sha256:'+createHash('sha256').update(b).digest('hex');
async function port(){const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const n=s.address().port;await new Promise(done=>s.close(done));return n;}
function raw(base,path,headers={},method='GET',body){
 return new Promise((done,fail)=>{
  const r=httpRequest(base,{path,headers,method,timeout:5000},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>done({status:res.statusCode,headers:res.headers,text:Buffer.concat(chunks).toString()}));res.on('error',fail);});
  r.on('error',fail);r.on('timeout',()=>r.destroy(Error('request timeout')));r.end(body);
 });
}
test('C32 local-private runtime preserves loopback origin cache and durable authority after restart',{skip:process.platform!=='linux'},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'privattice-c32-'));const dataDir=join(dir,'data'),policy=join(dir,'owner.json'),token=randomBytes(32).toString('hex');let local;
 const launch=async()=>{const webPort=await port();let enginePort=await port();while(enginePort===webPort)enginePort=await port();return startLocal({root,dataDir,privateAuthFile:policy,webPort,enginePort,stdio:'ignore'});};
 try{
  const manifest=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C32/manifest.json'),'utf8'));
  for(const f of manifest.fixtures){const b=await readFile(resolve(root,f.path));assert.equal(sha(b),f.sha256);JSON.parse(b);}
  await writeFile(policy,JSON.stringify({schema_version:1,tenant_id:'tenant:demo',token_sha256:sha(token).slice(7),expires_at:new Date(Date.now()+3600000).toISOString()}),{mode:0o600});
  assert.throws(()=>validateLaunchConfig({schema_version:1,bind_address:'0.0.0.0',web_port:4303,engine_port:4304,required_providers:[]}),e=>e.code==='ENGINE_BIND_NOT_LOOPBACK');
  assert.throws(()=>validateLaunchConfig({schema_version:1,bind_address:'127.0.0.1',web_port:4303,engine_port:4304,required_providers:['missing-provider']}),e=>e.code==='REQUIRED_PROVIDER_UNAVAILABLE');
  await assert.rejects(startLocal({root,engineBinary:join(dir,'missing-engine'),stdio:'ignore'}),e=>e.code==='ENGINE_BINARY_MISSING');
  local=await launch();assert.equal(local.webServer.address().address,'127.0.0.1');
  const snapshot=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C32/snapshot-positive.json'),'utf8'));
  const invalid=JSON.parse(await readFile(resolve(root,'tests/fixtures/privattice/C32/snapshot-invalid.json'),'utf8'));
  const req={schema_version:1,api_version:'v1',request_id:'c32-positive',snapshot};
  const post=(base,prefix,path,body,extra={})=>raw(base,prefix+path,{'content-type':'application/json',authorization:'Bearer '+token,...extra},'POST',JSON.stringify(body));
  async function boundary(){
   const web=local.webAddress,engine=local.engineAddress;
   for(const path of ['/','/healthz','/readyz','/runtime-config.json','/api/diagnostics','/api/engine/v1/meta','/api/engine/v1/auth/session']){
    const res=await raw(web,path,{authorization:'Bearer '+token});assert.equal(res.status,200,path);assert.equal(res.headers['cache-control'],'no-store',path);assert.equal(res.headers['access-control-allow-origin'],undefined);assert.equal(res.headers['x-content-type-options'],'nosniff');
   }
   for(const base of [web,engine]){
    const denied=await raw(base,'/healthz',{host:'untrusted.invalid','x-forwarded-host':'127.0.0.1'});assert.equal(denied.status,403);assert.equal(denied.headers['cache-control'],'no-store');
   }
   for(const path of ['/api/diagnostics','/api/engine/v1/meta','/api/engine/v1/auth/session','/readyz','/runtime-config.json']){
    const denied=await raw(web,path,{origin:'https://untrusted.invalid',authorization:'Bearer '+token,'x-forwarded-proto':'http','x-forwarded-host':new URL(web).host});assert.equal(denied.status,403,path);assert.equal(denied.headers['access-control-allow-origin'],undefined);
   }
   assert.equal((await raw(web,'/api/engine/v1/snapshots',{origin:'https://untrusted.invalid'},'OPTIONS')).status,403);
   for(const path of ['/api/engine/v1/%73napshots','/api/engine/v1/meta?upstream=http://untrusted.invalid','//api/engine/v1/meta'])assert.equal((await raw(web,path)).status,400,path);
   assert.equal((await raw(web,'/api/engine/v1/unknown')).status,404);
   const cross=await post(web,'/api/engine/v1','/snapshots',req,{origin:'https://untrusted.invalid'});assert.equal(cross.status,403);
   assert.equal((await post(engine,'/api/v1','/snapshots',req,{origin:'https://untrusted.invalid'})).status,403);
   const spoof=await raw(web,'/api/engine/v1/snapshots',{'content-type':'application/json','x-forwarded-user':'owner','x-tenant-id':'tenant:demo','cookie':'owner='+token},'POST',JSON.stringify(req));assert.equal(spoof.status,401);
   const malformed=await post(web,'/api/engine/v1','/snapshots',{...req,snapshot:invalid});assert.equal(malformed.status,400);assert.equal(JSON.parse(malformed.text).errors[0].code,'IMPORT_REQUIRED_COLUMN');
   const same=await post(web,'/api/engine/v1','/snapshots',req,{origin:web});assert.equal(same.status,200);assert.equal(same.headers['cache-control'],'no-store');return JSON.parse(same.text).result;
  }
  const saved=await boundary();const before=await readFile(join(dataDir,'manifest.json'));
  const scope={schema_version:1,tenant_id:saved.tenant_id,snapshot_id:saved.snapshot_id,snapshot_sha256:saved.snapshot_sha256};
  const p=await post(local.webAddress,'/api/engine/v1','/graph/projection',scope);assert.equal(p.status,200);const projection=JSON.parse(p.text).result;assert.equal(projection.authoritative,false);
  const q={...scope,edge_set_hash:projection.edge_set_hash,query:{source_entity_id:'principal:alice',target_entity_id:'resource:payroll',max_depth:6,max_paths:100,max_expanded_vertices:10000,deadline_ms:2000}};
  const query=await post(local.webAddress,'/api/engine/v1','/graph/paths',q);assert.equal(query.status,200);assert.equal(query.headers['cache-control'],'no-store');const result=JSON.parse(query.text).result;assert.equal(result.authoritative_access_decision,false);assert.equal(result.paths.length,1);
  await local.stop();local=await launch();const repeated=await boundary();assert.equal(repeated.replayed,true);assert.equal(repeated.snapshot_sha256,saved.snapshot_sha256);
  const again=await post(local.webAddress,'/api/engine/v1','/graph/paths',q);assert.equal(again.status,200);assert.deepEqual(JSON.parse(again.text).result,result);assert.deepEqual(await readFile(join(dataDir,'manifest.json')),before);
 }finally{await local?.stop();await rm(dir,{recursive:true,force:true});}
});
test('C32 static assets have bounded names and cache scope; no symlink or JSON leakage',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'privattice-c32-static-'));const publicRoot=join(dir,'public');await mkdir(join(publicRoot,'assets'),{recursive:true});
 const cfg={projectId:'test-project',apiBasePath:'/api',engineEnabled:false,maxPreviewBytes:1024};
 await writeFile(join(publicRoot,'index.html'),'shell');await writeFile(join(publicRoot,'assets','app-12345678.js'),'export {}');await writeFile(join(publicRoot,'assets','plain.js'),'export {}');await writeFile(join(publicRoot,'assets','private.json'),'synthetic sentinel');await symlink(join(publicRoot,'assets','plain.js'),join(publicRoot,'assets','link-12345678.js'));
 assert.throws(()=>createWebServer({root:publicRoot,config:cfg,projectId:'test-project',engineUrl:'https://untrusted.invalid:443/'}),/loopback/i);
 const server=createWebServer({root:publicRoot,config:cfg,projectId:'test-project'});server.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+server.address().port;
 try{
  assert.equal((await raw(base,'/assets/app-12345678.js')).headers['cache-control'],'public, max-age=31536000, immutable');
  assert.equal((await raw(base,'/assets/plain.js')).headers['cache-control'],'no-store');
  for(const path of ['/assets/private.json','/assets/link-12345678.js','/assets/%2e%2e/index.html','/assets/foo/bar.js']){const res=await raw(base,path);assert.ok([400,404].includes(res.status));assert.equal(res.headers['cache-control'],'no-store');assert.ok(!res.text.includes('synthetic sentinel'));}
  assert.equal((await raw(base,'/readyz')).status,200);assert.equal(JSON.parse((await raw(base,'/readyz')).text).scope,'web-shell');
  assert.equal((await raw(base,'/api/engine/v1/meta')).status,503);
 }finally{server.closeAllConnections();await new Promise(done=>server.close(done));await rm(dir,{recursive:true,force:true});}
});
