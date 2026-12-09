import { spawnSync } from 'node:child_process';
import { readFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
export const supportedNode=version=>{const m=/^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);if(!m)return false;const [,major,minor,patch]=m.map(Number);return major===24&&(minor>23||(minor===23&&patch>=0));};
export function setup(args=[],run=spawnSync,version=process.version){
 if(!supportedNode(version))throw new Error('Use Node.js 24.23.0 or a newer Node 24 release.');
 if(args.some(a=>!['--check','--skip-install'].includes(a)))throw new Error('Supported setup options: --check, --skip-install');
 const steps=args.includes('--skip-install')?[['run','build']]:[['ci','--ignore-scripts','--no-fund'],['run','build']];
 if(!args.includes('--check'))for(const step of steps){if(!process.env.npm_execpath)throw new Error('Run this command through npm run setup.');const r=run(process.execPath,[process.env.npm_execpath,...step],{cwd:root,stdio:'inherit'});if(r.error||r.status!==0)throw new Error('Setup failed at npm '+step.join(' '));}
 return{executed:!args.includes('--check'),steps,capability:'web-foundation',engineReady:false};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{
 if(process.argv[2]==='doctor'){let built=false;try{await access(new URL('../dist/web/index.html',import.meta.url));built=true;}catch{}const state=JSON.parse(await readFile(new URL('../plans/project-state.json',import.meta.url),'utf8'));console.log(JSON.stringify({nodeSupported:supportedNode(process.version),webAssetsBuilt:built,readiness:state.readiness,engineReady:state.core_ready,start:'npm start',next:'npm run plan -- next'},null,2));if(!built||!supportedNode(process.version))process.exitCode=1;}
 else console.log(JSON.stringify({...setup(process.argv.slice(3)),start:'npm start',note:'Full product usability requires the C30 workflow; complete OSS v1 requires C40.'},null,2));
}catch(e){console.error(e.message);process.exitCode=1;}}
