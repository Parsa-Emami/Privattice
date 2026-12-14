import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm,mkdir,access} from 'node:fs/promises';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const dir=await mkdtemp(join(tmpdir(),'privattice-c31-artifact-'));let local;
const pkg=resolve(process.argv[2]??'dist/full-release');
const hash=b=>createHash('sha256').update(b).digest('hex');
async function port(){const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const n=s.address().port;await new Promise(done=>s.close(done));return n;}
const verify=path=>execFileSync('sha256sum',['--check','SHA256SUMS.txt'],{cwd:path,encoding:'utf8'});
try{
 verify(pkg);const root=join(dir,'runtime');await mkdir(root);
 execFileSync('tar',['-xzf',join(pkg,'privattice-linux-amd64.tar.gz'),'-C',root]);
 verify(root);
 const evidence=JSON.parse(await readFile(join(pkg,'package-evidence.json'),'utf8'));
 const provenance=JSON.parse(await readFile(join(root,'provenance.json'),'utf8'));
 assert.equal(evidence.source_commit,provenance.source_commit);assert.equal(evidence.reproducible_archive,true);
 const bom=JSON.parse(await readFile(join(root,'sbom.cdx.json'),'utf8'));assert.equal(bom.bomFormat,'CycloneDX');assert.ok(bom.components.some(x=>x.name==='react'));await access(join(root,'licenses/go/LICENSE'));await access(join(root,'licenses/npm/react/LICENSE'));
 const manifest=JSON.parse(await readFile(join(root,'tests/fixtures/privattice/C31/manifest.json'),'utf8'));for(const f of manifest.fixtures){const raw=await readFile(join(root,f.path));assert.equal('sha256:'+hash(raw),f.sha256);}
 const policy=join(dir,'owner.json'),dataDir=join(dir,'data'),token=randomBytes(32).toString('hex');
 await writeFile(policy,JSON.stringify({schema_version:1,tenant_id:'tenant:demo',token_sha256:hash(token),expires_at:new Date(Date.now()+3600000).toISOString()}),{mode:0o600});
 const {startLocal}=await import(pathToFileURL(join(root,'scripts/start-local.mjs')).href);
 const start=async()=>{const webPort=await port();let enginePort=await port();while(enginePort===webPort)enginePort=await port();return startLocal({root,dataDir,privateAuthFile:policy,webPort,enginePort,stdio:'ignore'});};
 local=await start();
 const ready=await fetch(local.webAddress+'/readyz').then(r=>r.json());assert.equal(ready.engineReady,true);assert.equal(ready.storageReady,true);assert.equal(ready.identityReady,true);
 const snap=JSON.parse(await readFile(join(root,'tests/fixtures/privattice/C31/snapshot-positive.json'),'utf8'));
 const invalid=JSON.parse(await readFile(join(root,'tests/fixtures/privattice/C31/snapshot-invalid.json'),'utf8'));
 const post=async(path,body,credential=token)=>{const res=await fetch(local.webAddress+'/api/engine/v1'+path,{method:'POST',headers:{'content-type':'application/json',...(credential?{authorization:'Bearer '+credential}:{})},body:JSON.stringify(body)});return {status:res.status,data:await res.json()};};
 const req={schema_version:1,api_version:'v1',request_id:'c31-packaged',snapshot:snap};
 assert.equal((await post('/snapshots',req,'')).status,401);assert.equal((await post('/snapshots',{...req,snapshot:invalid})).status,400);
 const c=await post('/snapshots',req);assert.equal(c.status,200);const receipt=c.data.result;
 const before=await readFile(join(dataDir,'manifest.json'));
 const scope={schema_version:1,tenant_id:receipt.tenant_id,snapshot_id:receipt.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};
 const p=await post('/graph/projection',scope);assert.equal(p.status,200);assert.equal(p.data.result.authoritative,false);
 const q={...scope,edge_set_hash:p.data.result.edge_set_hash,query:{source_entity_id:'principal:alice',target_entity_id:'resource:payroll',max_depth:6,max_paths:100,max_expanded_vertices:10000,deadline_ms:2000}};
 const result=await post('/graph/paths',q);assert.equal(result.status,200);assert.equal(result.data.result.paths.length,1);assert.equal(result.data.result.authoritative_access_decision,false);
 await local.stop();local=await start();const replay=await post('/snapshots',req);assert.equal(replay.status,200);assert.equal(replay.data.result.replayed,true);assert.deepEqual(await readFile(join(dataDir,'manifest.json')),before);
 const repeat=await post('/graph/paths',q);assert.deepEqual(repeat.data.result,result.data.result);await local.stop();local=undefined;
 // Deliberate corruption in the disposable extracted artifact must be detected.
 await writeFile(join(root,'README.md'),'tampered');assert.throws(()=>verify(root));
 console.log(JSON.stringify({passed:true,artifact:evidence.runtime_archive_sha256,source_commit:evidence.source_commit,installed_runtime:true,restart:true,idempotent_replay:true,manifest_unchanged:true,tamper_rejected:true,authority_only_in_graph:false}));
}finally{await local?.stop();await rm(dir,{recursive:true,force:true});}
