import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm,symlink,readdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {artifacts,inspectCandidate} from '../../scripts/verify-release.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const commit='1'.repeat(40),tree='2'.repeat(40);
async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'c35-intake-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const runtime='test runtime',source='test source';
 const evidence={schema_version:1,passed:true,source_commit:commit,source_tree:tree,
  source_archive_sha256:hash(source),runtime_archive_sha256:hash(runtime),runtime_files:3,
  reproducible_payload:true,reproducible_archive:true,scope:'candidate',published:false};
 const put=(index,bytes)=>writeFile(join(dir,artifacts[index]),bytes);
 async function build(change={},transform=x=>x){
  const raw=transform(JSON.stringify({...evidence,...change},null,2)+'\n');
  const bytes=[raw,runtime,source];
  const sums=bytes.map((x,i)=>hash(x)+'  '+artifacts[i+1]+'\n').join('');
  await Promise.all([sums,...bytes].map((x,i)=>put(i,x)));
  return sums;
 }
 const sums=await build();
 return {dir,build,sums,put,inspect:()=>inspectCandidate(dir,commit,tree)};
}
test('C35A read-only intake requires independent source and never grants trust',async t=>{
 const {dir,inspect}=await fixture(t);
 const cli=(...args)=>spawnSync(process.execPath,['scripts/inspect-release-candidate.mjs',dir,...args],{encoding:'utf8'});
 const result=cli(commit,tree);
 assert.equal(result.status,0,result.stderr);
 const report=JSON.parse(result.stdout);
 assert.deepEqual(report,await inspect());
 assert.equal(report.integrity_checked,true);
 assert.equal(report.signature_verified,false);
 assert.equal(report.publication_authorized,false);
 assert.deepEqual(report.artifacts.map(a=>a.name),artifacts);
 assert.deepEqual((await readdir(dir)).sort(),artifacts);
 for(const args of [[],[commit,'short'],[tree,commit],[commit,commit],[commit,tree,'extra']]){
  const failure=cli(...args);assert.equal(failure.status,1);assert.equal(failure.stdout,'');
 }
});
test('C35A rejects altered claims even with matching recomputed checksums',async t=>{
 const {inspect,build}=await fixture(t);
 for(const update of [{runtime_files:0},{runtime_files:1.5},{published:true},{scope:'stable'},
  {passed:false},{reproducible_archive:false},{reproducible_payload:false},{schema_version:2},
  {source_archive_sha256:hash('other')},{unknown:true}]){
  await build(update);await assert.rejects(inspect(),/EVIDENCE_MISMATCH/);
 }
 await build({},raw=>raw.replace('{','{"passed":false,'));
 await assert.rejects(inspect(),/EVIDENCE_MISMATCH/);
});
test('C35A rejects missing, additional and linked entries and modified bytes',async t=>{
 const {inspect,dir,sums,put,build}=await fixture(t);
 for(const bad of [sums.trim(),sums+sums,sums.replace('  ',' *'),sums.replaceAll('\n','\r\n'),sums.replace('package','../package')]){
  await put(0,bad);await assert.rejects(inspect(),/CHECKSUM_MISMATCH/);
 }
 for(const index of [2,3]){
  await build();await put(index,'changed');await assert.rejects(inspect(),/EVIDENCE_MISMATCH/);
 }
 await build();
 const extra=join(dir,'.hidden');await writeFile(extra,'x');await assert.rejects(inspect(),/ARTIFACT_SET/);await rm(extra);
 const path=join(dir,artifacts[2]);await rm(path);await assert.rejects(inspect(),/ARTIFACT_SET/);
 await symlink(artifacts[3],path);await assert.rejects(inspect(),/ARTIFACT_SET/);
});
