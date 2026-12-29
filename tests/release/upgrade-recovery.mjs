import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,createHash,sign,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,cp,readFile,writeFile,rm,rename,unlink,symlink} from 'node:fs/promises';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {inspectCandidate,verifyRelease,canonicalManifest,measureArtifacts,keyFingerprint} from '../../scripts/verify-release.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
const hash=b=>createHash('sha256').update(b).digest('hex');
const readJSON=async p=>JSON.parse(await readFile(p,'utf8'));
async function port(){const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const n=s.address().port;await new Promise(done=>s.close(done));return n;}
const report={schema_version:1,passed:false,scope:'signed candidate distribution with ephemeral independently pinned test trust; actual packaged upgrade and binary rollback',production_signer:false,published:false};
const dir=await mkdtemp(join(tmpdir(),'privattice-c35-'));let local,worktree;
try{
 assert.equal(process.platform,'linux');assert.equal(process.arch,'x64');
 const manifest=await readJSON(join(root,'tests/fixtures/privattice/C35/manifest.json'));
 assert.equal(manifest.provenance.contains_real_customer_data,false);assert.equal(manifest.provenance.license,'Apache-2.0');
 for(const f of manifest.fixtures)assert.equal('sha256:'+hash(await readFile(join(root,f.path))),f.sha256);
 const previous=manifest.previous.commit,previousTree=manifest.previous.tree;
 assert.equal(git(['rev-parse',previous+'^{tree}']),previousTree);git(['merge-base','--is-ancestor',previous,'HEAD']);
 const current=git(['rev-parse','HEAD']),currentTree=git(['rev-parse','HEAD^{tree}']);
 worktree=join(dir,'previous-source');git(['worktree','add','--detach',worktree,previous]);
 const oldPkg=join(dir,'old-package');execFileSync(process.execPath,['scripts/package-product.mjs',oldPkg],{cwd:worktree,stdio:'inherit',timeout:360000});
 const newPkg=join(dir,'new-package');await cp(resolve(root,'dist/full-release'),newPkg,{recursive:true});
 const intake=await inspectCandidate(newPkg,current,currentTree);
 assert.equal(intake.integrity_checked,true);assert.equal(intake.signature_verified,false);assert.equal(intake.publication_authorized,false);
 const trustDir=join(dir,'independent-trust');await mkdir(trustDir,{mode:0o700});
 const {publicKey,privateKey}=generateKeyPairSync('ed25519'),other=generateKeyPairSync('ed25519');
 const pem=publicKey.export({format:'pem',type:'spki'}),keyPath=join(trustDir,'release-public.pem');await writeFile(keyPath,pem,{mode:0o600});
 const fingerprint=keyFingerprint(pem),now=Math.floor(Date.now()/1000);
 const trust=(source,tree,last)=>({public_key:keyPath,key_sha256:fingerprint,channel:'candidate',source_commit:source,source_tree:tree,last_accepted_revision:last});
 async function seal(pkg,source,tree,revision,options={}){
  const value={schema_version:1,project:'Privattice',channel:'candidate',platform:'linux/amd64',source_commit:source,source_tree:tree,revision,issued_at:now-60,expires_at:now+3600,key_sha256:fingerprint,artifacts:await measureArtifacts(pkg),...options};
  const bytes=canonicalManifest(value);await writeFile(join(pkg,'release.json'),bytes);await writeFile(join(pkg,'release.sig'),sign(null,bytes,privateKey).toString('base64')+'\n');return bytes;
 }
 const oldTrust=trust(previous,previousTree,0),newTrust=trust(current,currentTree,1);
 await seal(oldPkg,previous,previousTree,1);const verifiedOld=await verifyRelease(oldPkg,oldTrust,{now});assert.equal(verifiedOld.revision,1);
 const original=await seal(newPkg,current,currentTree,2);const verifiedNew=await verifyRelease(newPkg,newTrust,{now});assert.equal(verifiedNew.revision,2);
 const unlisted=join(newPkg,'unexpected.txt');await writeFile(unlisted,'unsigned');
 await assert.rejects(verifyRelease(newPkg,newTrust,{now}),/ARTIFACT_SET/);await unlink(unlisted);
 const sigPath=join(newPkg,'release.sig'),sig=await readFile(sigPath),payloadPath=join(newPkg,'release.json');
 const wrong=sign(null,original,other.privateKey).toString('base64')+'\n';await writeFile(sigPath,wrong);await assert.rejects(verifyRelease(newPkg,newTrust,{now}),/UNTRUSTED_SIGNATURE/);await writeFile(sigPath,sig);
 await unlink(sigPath);await assert.rejects(verifyRelease(newPkg,newTrust,{now}));await writeFile(sigPath,sig);
 const changed=Buffer.from(original);const pos=changed.indexOf(Buffer.from('"revision":2'));assert.ok(pos>=0);changed[pos+11]=51;await writeFile(payloadPath,changed);await assert.rejects(verifyRelease(newPkg,newTrust,{now}));await writeFile(payloadPath,original);
 const artifact=join(newPkg,'privattice-linux-amd64.tar.gz'),raw=await readFile(artifact),corrupt=Buffer.from(raw);corrupt[0]^=1;await writeFile(artifact,corrupt);await assert.rejects(verifyRelease(newPkg,newTrust,{now}),/ARTIFACT_MISMATCH/);await writeFile(artifact,raw);
 const evidence=join(newPkg,'package-evidence.json');await rename(evidence,evidence+'.saved');await assert.rejects(verifyRelease(newPkg,newTrust,{now}));await rename(evidence+'.saved',evidence);
 await assert.rejects(verifyRelease(newPkg,{...newTrust,key_sha256:'0'.repeat(64)},{now}),/UNTRUSTED_KEY/);
 await assert.rejects(verifyRelease(newPkg,{...newTrust,source_tree:'0'.repeat(40)},{now}),/IDENTITY_MISMATCH/);
 await assert.rejects(verifyRelease(newPkg,{...newTrust,last_accepted_revision:2},{now}),/STALE_OR_REPLAYED/);
 await assert.rejects(verifyRelease(oldPkg,{...oldTrust,last_accepted_revision:2},{now}),/STALE_OR_REPLAYED/);
 await assert.rejects(verifyRelease(newPkg,newTrust,{now:now+3600}),/EXPIRED/);
 const inBundle=join(newPkg,'untrusted.pem');await writeFile(inBundle,pem);await assert.rejects(verifyRelease(newPkg,{...newTrust,public_key:inBundle},{now}),/INDEPENDENT/);await unlink(inBundle);
 await verifyRelease(newPkg,newTrust,{now});
 // Install verified archives into separate disposable directories, never into the data root.
 async function install(pkg,trustPolicy){const proof=await verifyRelease(pkg,trustPolicy,{now});const target=join(dir,'runtime-'+proof.revision);await mkdir(target);execFileSync('tar',['--no-same-owner','--no-same-permissions','-xzf',join(pkg,'privattice-linux-amd64.tar.gz'),'-C',target]);execFileSync('sha256sum',['--check','SHA256SUMS.txt'],{cwd:target,stdio:'ignore'});return target;}
 const oldRoot=await install(oldPkg,oldTrust),newRoot=await install(newPkg,newTrust);
 const policy=join(dir,'owner.json'),dataDir=join(dir,'data'),token=randomBytes(32).toString('hex');
 await writeFile(policy,JSON.stringify({schema_version:1,tenant_id:'tenant:demo',token_sha256:hash(token),expires_at:new Date(Date.now()+3600000).toISOString()}),{mode:0o600});
 async function launch(source){const {startLocal}=await import(pathToFileURL(join(source,'scripts/start-local.mjs')).href);const webPort=await port();let enginePort=await port();while(webPort===enginePort)enginePort=await port();local=await startLocal({root:source,dataDir,privateAuthFile:policy,webPort,enginePort,stdio:'ignore'});}
 async function stop(){await local.stop();local=undefined;}
 const post=async(path,body)=>{const res=await fetch(local.webAddress+'/api/engine/v1'+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});return {status:res.status,body:await res.json()};};
 const accept=(r,status=200)=>{assert.equal(r.status,status);return r.body.result;};
 const snapshot=await readJSON(join(root,'tests/fixtures/privattice/C35/snapshot-positive.json')),invalid=await readJSON(join(root,'tests/fixtures/privattice/C35/snapshot-invalid.json'));
 const expected=await readJSON(join(root,'tests/fixtures/privattice/C35/expected-analysis.json'));
 const request={schema_version:1,api_version:'v1',request_id:'c35-old',snapshot};
 const history={schema_version:1,tenant_id:'tenant:demo',before_revision:0,limit:5};
 async function analysis(receipt){const scope={schema_version:1,tenant_id:receipt.tenant_id,snapshot_id:receipt.snapshot_id,snapshot_sha256:receipt.snapshot_sha256};const projection=accept(await post('/graph/projection',scope));assert.equal(projection.authoritative,false);const q={...scope,edge_set_hash:projection.edge_set_hash,query:{...expected.query,max_expanded_vertices:10000}};const out=accept(await post('/graph/paths',q));assert.equal(out.authoritative_access_decision,false);return out;}
 await launch(oldRoot);assert.equal((await post('/snapshots',{...request,snapshot:invalid})).status,400);
 const saved=accept(await post('/snapshots',request));assert.deepEqual((await analysis(saved)).paths,expected.expected.paths);const first=await readFile(join(dataDir,'manifest.json'));await stop();
 await launch(newRoot);assert.deepEqual(await readFile(join(dataDir,'manifest.json')),first);assert.deepEqual((await analysis(saved)).paths,expected.expected.paths);
 const next=structuredClone(snapshot);next.snapshot_id='c35-new-denied';for(const e of next.relationships)if(e.kind==='grants')e.effect='deny';
 const newer=accept(await post('/snapshots',{...request,request_id:'c35-new',snapshot:next}));assert.ok(newer.revision>saved.revision);assert.deepEqual((await analysis(newer)).paths,[]);
 const latest=await readFile(join(dataDir,'manifest.json'));assert.equal(accept(await post('/snapshots',request)).replayed,true);assert.equal((await post('/snapshots',{...request,snapshot:next})).status,409);assert.deepEqual(await readFile(join(dataDir,'manifest.json')),latest);await stop();
 // Roll back the already verified executable only. Do not admit an old release
 // as a new update, copy an old manifest, or change the trusted revision floor.
 await assert.rejects(verifyRelease(oldPkg,{...oldTrust,last_accepted_revision:2},{now}),/STALE_OR_REPLAYED/);
 execFileSync('sha256sum',['--check','SHA256SUMS.txt'],{cwd:oldRoot,stdio:'ignore'});
 await launch(oldRoot);assert.deepEqual(await readFile(join(dataDir,'manifest.json')),latest);assert.equal(accept(await post('/inventory/history',history)).entries[0].snapshot_id,next.snapshot_id);assert.deepEqual((await analysis(newer)).paths,[]);assert.deepEqual((await analysis(saved)).paths,expected.expected.paths);await stop();
 await launch(newRoot);assert.deepEqual(await readFile(join(dataDir,'manifest.json')),latest);assert.deepEqual((await analysis(newer)).paths,[]);await stop();
 Object.assign(report,{passed:true,previous_commit:previous,previous_tree:previousTree,current_checkout:current,current_tree:currentTree,fixture_hashes:Object.fromEntries(manifest.fixtures.map(x=>[x.id,x.sha256])),unsigned_candidate_checked:true,signed_artifacts_verified:true,ephemeral_key_sha256:fingerprint,negative_signature_and_artifact_checks:true,stale_release_rejected:true,installed_old:true,upgraded:true,binary_rollback:true,forward_recovery:true,latest_inventory_unchanged:true,old_inventory_revision:saved.revision,new_inventory_revision:newer.revision,authority_only_in_graph:false,old_release:verifiedOld,new_release:verifiedNew});
}catch(error){report.error=error.code??error.message;process.exitCode=1;}
finally{try{await local?.stop();}finally{if(worktree)try{git(['worktree','remove','--force',worktree]);}catch{}await rm(dir,{recursive:true,force:true});}}
console.log(JSON.stringify(report));if(process.argv[2])await writeFile(resolve(process.argv[2]),JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
