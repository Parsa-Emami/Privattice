import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,mkdir,rm,access} from 'node:fs/promises';
import {tmpdir,platform,arch,cpus,totalmem} from 'node:os';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';

const root=fileURLToPath(new URL('../',import.meta.url));
const args=process.argv.slice(2);
const outputIndex=args.indexOf('--output');
if(outputIndex!==0||!args[1]||args.length>3||(args.length===3&&args[2]!=='--install-browser-deps'))throw Error('Usage: npm run test:clone -- --guide-only --output /absolute/evidence.json [--install-browser-deps]');
const output=resolve(args[1]);
const temp=await mkdtemp(join(tmpdir(),'privattice-c36-'));
const checkout=join(temp,'checkout'),home=join(temp,'home');
const npm=process.env.npm_execpath;
const report={schema_version:1,commit_id:'C36',passed:false,guide:'docs/release/USER_GUIDE.md',mode:'automated clean-environment guide reproduction',independent_human:false,commands:[],browser:null,failures:[],limitations:['Compiler and browser provisioning are harness prerequisites, not part of user effort.','No human usability, fresh OS installation, or publication claim.']};
const digest=b=>'sha256:'+createHash('sha256').update(b).digest('hex');
const started=performance.now();
let stage='preflight';
function run(label,command,argv,cwd,env,expected=0,pattern=null,timeout=360000){
  stage=label;
  const start=performance.now();
  const result=spawnSync(command,argv,{cwd,env,encoding:'utf8',timeout,maxBuffer:32*1024*1024});
  const observed=(result.stdout??'')+(result.stderr??'');
  const passed=!result.error&&result.status===expected&&(!pattern||pattern.test(observed));
  report.commands.push({command:label,exit_code:result.status,expected_exit_code:expected,elapsed_ms:Math.round(performance.now()-start),passed});
  if(!passed)throw Error('COMMAND_FAILED');
  return result.stdout.trim();
}
try{
  assert.equal(platform(),'linux');assert.equal(arch(),'x64');assert.ok(npm);
  const cleanEnv={PATH:process.env.PATH,HOME:home,USER:process.env.USER??'runner',LANG:'C.UTF-8',CI:'true',GOTOOLCHAIN:'local',GOWORK:'off',GOCACHE:join(temp,'go-cache'),GOMODCACHE:join(temp,'go-mod-cache'),npm_config_cache:join(temp,'npm-cache'),npm_config_userconfig:join(home,'.npmrc'),GIT_CONFIG_NOSYSTEM:'1',PLAYWRIGHT_BROWSERS_PATH:join(temp,'browsers'),TMPDIR:temp};
  for(const key of ['HTTPS_PROXY','HTTP_PROXY','NO_PROXY','https_proxy','http_proxy','no_proxy','SSL_CERT_FILE','SSL_CERT_DIR','NODE_EXTRA_CA_CERTS'])if(process.env[key])cleanEnv[key]=process.env[key];
  await mkdir(home);await mkdir(join(temp,'empty-path'));
  const commit=run('git rev-parse HEAD','git',['rev-parse','HEAD'],root,cleanEnv);
  const tree=run('git rev-parse HEAD^{tree}','git',['rev-parse','HEAD^{tree}'],root,cleanEnv);
  report.source={commit,tree};
  run('git clone --no-local','git',['clone','--quiet','--no-local',root,checkout],temp,cleanEnv);
  run('git checkout exact candidate','git',['checkout','--quiet','--detach',commit],checkout,cleanEnv);
  assert.equal(run('cloned tree identity','git',['rev-parse','HEAD^{tree}'],checkout,cleanEnv),tree);
  await assert.rejects(access(join(checkout,'node_modules')), {code:'ENOENT'});
  await assert.rejects(access(join(checkout,'dist')), {code:'ENOENT'});
  report.clean_checkout=true;
  const guide=await readFile(join(checkout,report.guide));report.guide_sha256=digest(guide);
  const text=guide.toString('utf8');
  for(const instruction of ['npm run setup','npm run doctor','npm start','node scripts/private-owner.mjs "$work/owner.json" tenant:demo','npm start -- --data-dir "$work/data" --private-auth-file "$work/owner.json"','Choose JSON file','Load import history'])assert.ok(text.includes(instruction),'guide instruction missing');
  const pins=JSON.parse(await readFile(join(checkout,'docs/engineering/toolchain-lock.json'),'utf8'));
  const node=process.versions.node,npmVersion=run('npm --version',process.execPath,[npm,'--version'],checkout,cleanEnv),go=run('go version','go',['version'],checkout,cleanEnv);
  assert.equal(node,pins.runtimes.node.version);assert.equal(npmVersion,pins.runtimes.node.npm_version);assert.match(go,new RegExp('^go version go'+pins.runtimes.go.version.replaceAll('.','\\.')+' linux/amd64$'));
  report.tools={node,npm:npmVersion,go,platform:platform(),arch:arch(),logical_cpus:cpus().length,total_memory_bytes:totalmem()};
  report.source.identity=run('source identity','python3',['scripts/source_identity.py'],checkout,cleanEnv);
  const manifestPath='tests/fixtures/privattice/C36/manifest.json';
  const manifest=JSON.parse(await readFile(join(checkout,manifestPath),'utf8'));
  assert.equal(manifest.provenance.license,'Apache-2.0');assert.equal(manifest.provenance.contains_real_customer_data,false);
  report.fixtures={license:'Apache-2.0',manifest:manifestPath,hashes:{}};
  for(const f of manifest.fixtures){
    const raw=await readFile(join(checkout,f.path));
    assert.equal(digest(raw),f.sha256);assert.equal(digest(await readFile(join(checkout,f.derived_from))),f.sha256);
    report.fixtures.hashes[f.id]=f.sha256;
  }
  run('missing Go prerequisite',process.execPath,['scripts/oss-bootstrap.mjs','setup','--check'],checkout,{...cleanEnv,PATH:join(temp,'empty-path')},1,/Go .* is required/);
  run('npm run setup',process.execPath,[npm,'run','setup'],checkout,cleanEnv,0,null,480000);
  run('npm run doctor',process.execPath,[npm,'run','doctor'],checkout,cleanEnv);
  run('browser harness provisioning',process.execPath,[join(checkout,'node_modules/@playwright/test/cli.js'),'install',...(args.includes('--install-browser-deps')?['--with-deps']:[]),'chromium'],checkout,cleanEnv,0,null,480000);
  const browserReport=join(temp,'browser-observed.json');
  const testResult=spawnSync(process.execPath,[join(checkout,'node_modules/@playwright/test/cli.js'),'test','--config','playwright.c36.config.ts'],{cwd:checkout,env:{...cleanEnv,npm_execpath:npm,C36_BROWSER_EVIDENCE:browserReport},encoding:'utf8',timeout:240000,maxBuffer:8*1024*1024});
  stage='browser guide workflow';
  report.commands.push({command:stage,exit_code:testResult.status,expected_exit_code:0,signal:testResult.signal??null,spawn_error:testResult.error?.code??null,passed:testResult.status===0&&!testResult.error});
  try{report.browser=JSON.parse(await readFile(browserReport,'utf8'));}catch{report.failures.push({stage,code:'MISSING_BROWSER_OBSERVATION'});}
  assert.equal(testResult.status,0);assert.equal(report.browser?.passed,true);assert.equal(report.browser?.restart_verified,true);assert.equal(report.browser?.authority_unchanged,true);
  assert.equal(report.browser?.rejected_after_restart,true);
  assert.deepEqual(report.browser?.validation_rejection_codes,['RELATIONSHIP_PROVENANCE_REQUIRED','RELATIONSHIP_ENDPOINT_NOT_FOUND']);
  assert.equal(report.browser?.commit_rejection_code,'IMPORT_REQUIRED_COLUMN');
  assert.deepEqual(report.browser.steps.map(s=>s.id),['demo','owner','invalid','import','paths','provenance','simulation','reports','rebuild','outage','restart']);
  assert.deepEqual(report.browser.negative_cases,['unavailable required provider','invalid inventory','malformed JSON','actual runtime outage']);
  assert.equal(report.browser.failures.length,0);
  report.passed=true;
}catch{
  report.failures.push({stage,code:'ONBOARDING_STAGE_FAILED'});
  process.exitCode=1;
}finally{
  report.elapsed_ms=Math.round(performance.now()-started);
  await writeFile(output,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
  await rm(temp,{recursive:true,force:true});
}
