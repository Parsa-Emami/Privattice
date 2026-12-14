import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes,generateKeyPairSync} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm,mkdir} from 'node:fs/promises';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {startLocal} from './start-local.mjs';
import {signEvidence,verifyEvidence} from './verify-engine-tests.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const fixture=join(root,'tests/fixtures/privattice/C33');
const sha=b=>'sha256:'+createHash('sha256').update(b).digest('hex');
const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
async function port(){const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const n=s.address().port;await new Promise(done=>s.close(done));return n;}
const report={schema_version:1,passed:false,scope:'previous verified implementation to current local-private runtime',published_version:false};
let local;const dir=await mkdtemp(join(tmpdir(),'privattice-c33-'));
try{
 assert.equal(process.platform,'linux');assert.equal(process.arch,'x64');
 const manifest=JSON.parse(await readFile(join(fixture,'manifest.json'),'utf8'));assert.equal(manifest.provenance.contains_real_customer_data,false);
 const {commit,tree}=manifest.previous;
 assert.equal(commit,'0b2fe13878b453f22b8450f2908ee03746ab494a');assert.equal(tree,'9282a3b909ce0018bcbe35a882b3883418095fd5');
 assert.equal(git(['rev-parse',commit+'^{tree}']),tree,'Missing or changed previous source');
 execFileSync('git',['merge-base','--is-ancestor',commit,'HEAD'],{cwd:root});
 for(const f of manifest.fixtures)assert.equal(sha(await readFile(join(root,f.path))),f.sha256);
 const oldRoot=join(dir,'previous');await mkdir(oldRoot);
 const archive=join(dir,'previous.tar');execFileSync('git',['archive','--format=tar','--output='+archive,commit],{cwd:root});
 execFileSync('tar',['-xf',archive,'-C',oldRoot]);
 // Execute the actual pinned prior build, not a reconstructed current fixture.
 execFileSync('npm',['run','setup'],{cwd:oldRoot,stdio:'inherit',timeout:240000,env:{...process.env,GOTOOLCHAIN:'local',GOWORK:'off'}});
 const previous=await import(pathToFileURL(join(oldRoot,'scripts/start-local.mjs')).href);
 const policy=join(dir,'owner.json'),dataDir=join(dir,'data'),token=randomBytes(32).toString('hex');
 await writeFile(policy,JSON.stringify({schema_version:1,tenant_id:'tenant:demo',token_sha256:sha(token).slice(7),expires_at:new Date(Date.now()+3600000).toISOString()}),{mode:0o600});
 async function launch(start,source){const webPort=await port();let enginePort=await port();while(webPort===enginePort)enginePort=await port();return start({root:source,dataDir,privateAuthFile:policy,webPort,enginePort,stdio:'ignore'});}
 const post=async(path,body)=>{const res=await fetch(local.webAddress+'/api/engine/v1'+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});return {status:res.status,body:await res.json()};};
 const accepted=(r,status=200)=>{assert.equal(r.status,status);return r.body.result;};
 const snapshot=JSON.parse(await readFile(join(fixture,'snapshot-positive.json'),'utf8'));
 const expected=JSON.parse(await readFile(join(fixture,'expected-analysis.json'),'utf8'));
 const request={schema_version:1,api_version:'v1',request_id:'c33-n-1',snapshot};
 local=await launch(previous.startLocal,oldRoot);
 const saved=accepted(await post('/snapshots',request));assert.equal(saved.persisted,true);
 const scope={schema_version:1,tenant_id:snapshot.tenant_id,snapshot_id:snapshot.snapshot_id,snapshot_sha256:saved.snapshot_sha256};
 const projection=accepted(await post('/graph/projection',scope));assert.equal(projection.edge_set_hash,expected.expected.edge_set_hash);assert.equal(projection.authoritative,false);
 const q={...scope,edge_set_hash:projection.edge_set_hash,query:{...expected.query,max_expanded_vertices:10000}};
 const oldBundle=accepted(await post('/export/analysis',q));assert.equal(sha(oldBundle.payload_json),oldBundle.payload_sha256);
 const oldPayload=JSON.parse(oldBundle.payload_json);assert.deepEqual(oldPayload.analysis.paths,expected.expected.paths);assert.equal(oldPayload.authoritative_access_decision,false);
 const oldBytes=await readFile(join(dataDir,'manifest.json'));
 await local.stop();local=undefined;
 local=await launch(startLocal,root);
 const restored=accepted(await post('/graph/projection',scope));assert.deepEqual(restored,projection);
 const current=accepted(await post('/export/analysis',q));assert.deepEqual(current,oldBundle,'Previous exported bundle changed');
 assert.deepEqual(await readFile(join(dataDir,'manifest.json')),oldBytes);
 // A newer valid snapshot is not replaced by stale replay or changed operation.
 const next=structuredClone(snapshot);next.snapshot_id='c33-current-denied';for(const e of next.relationships)if(e.kind==='grants')e.effect='deny';
 const newer=accepted(await post('/snapshots',{...request,request_id:'c33-current',snapshot:next}));assert.ok(newer.revision>saved.revision);
 const lastBytes=await readFile(join(dataDir,'manifest.json'));
 const replay=accepted(await post('/snapshots',request));assert.equal(replay.replayed,true);assert.equal(replay.revision,saved.revision);
 assert.equal((await post('/snapshots',{...request,snapshot:next})).status,409);
 const history=accepted(await post('/inventory/history',{schema_version:1,tenant_id:snapshot.tenant_id,before_revision:0,limit:5}));assert.equal(history.entries[0].snapshot_id,next.snapshot_id);
 const freshScope={...scope,snapshot_id:next.snapshot_id,snapshot_sha256:newer.snapshot_sha256};
 const fresh=accepted(await post('/graph/projection',freshScope));const noPaths=accepted(await post('/graph/paths',{...q,...freshScope,edge_set_hash:fresh.edge_set_hash}));assert.deepEqual(noPaths.paths,[]);assert.equal(noPaths.authoritative_access_decision,false);
 assert.deepEqual(await readFile(join(dataDir,'manifest.json')),lastBytes);
 // Evidence test key is ephemeral and only trusted by this test; raw report
 // remains checksummed, not a signed authorization or production signature.
 const trusted=generateKeyPairSync('ed25519'),stranger=generateKeyPairSync('ed25519');
 const payload={schema_version:1,source:commit,revision:newer.revision,issued_at:100,expires_at:200,passed:true,report_sha256:oldBundle.payload_sha256,inventory_sha256:sha(lastBytes)};
 const options={source:commit,now:150,lastRevision:saved.revision};
 const envelope=signEvidence(payload,trusted.privateKey);assert.deepEqual(verifyEvidence(envelope,trusted.publicKey,options),payload);
 const modified=Buffer.from(envelope.payload,'base64');modified[0]^=1;
 assert.throws(()=>verifyEvidence({...envelope,payload:modified.toString('base64')},trusted.publicKey,options),/Untrusted/);
 assert.throws(()=>verifyEvidence(null,trusted.publicKey,options),/Missing/);
 assert.throws(()=>verifyEvidence(signEvidence(payload,stranger.privateKey),trusted.publicKey,options),/Untrusted/);
 for(const change of [{now:200},{lastRevision:newer.revision},{source:'0'.repeat(40)}])assert.throws(()=>verifyEvidence(envelope,trusted.publicKey,{...options,...change}),/Stale/);
 const changed=Buffer.from(oldBundle.payload_json);changed[0]^=1;assert.notEqual(sha(changed),oldBundle.payload_sha256);
 await local.stop();local=await launch(startLocal,root);assert.deepEqual(await readFile(join(dataDir,'manifest.json')),lastBytes);assert.deepEqual(accepted(await post('/export/analysis',q)),oldBundle);
 Object.assign(report,{passed:true,previous_commit:commit,previous_tree:tree,current_checkout:git(['rev-parse','HEAD']),current_tree:git(['rev-parse','HEAD^{tree}']),fixture_hashes:Object.fromEntries(manifest.fixtures.map(x=>[x.id,x.sha256])),previous_report_sha256:oldBundle.payload_sha256,old_revision:saved.revision,new_revision:newer.revision,previous_store_reopened:true,export_byte_equal:true,stale_replay_no_mutation:true,restart:true,tamper_missing_untrusted_expired_replayed_evidence_rejected:true,authority_only_in_graph:false});
}catch(error){report.error=error instanceof Error?error.message:String(error);process.exitCode=1;}
finally{try{await local?.stop();}finally{await rm(dir,{recursive:true,force:true});}}
console.log(JSON.stringify(report));
if(process.argv[2])await writeFile(resolve(process.argv[2]),JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
