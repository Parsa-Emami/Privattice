import { spawnSync } from 'node:child_process';
import { readFile, access } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
const minimumNodeVersion=readFileSync(new URL('../.nvmrc',import.meta.url),'utf8').trim();
function parseVersion(version){const m=/^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(version));return m?m.slice(1).map(Number):null;}
function compareVersion(a,b){for(let i=0;i<3;i++){if(a[i]!==b[i])return a[i]-b[i];}return 0;}
export const supportedNode=(version,minimum=minimumNodeVersion)=>{const actual=parseVersion(version),floor=parseVersion(minimum);return Boolean(actual&&floor&&actual[0]===24&&floor[0]===24&&compareVersion(actual,floor)>=0);};
export function setup(args=[],run=spawnSync,version=process.version){
 if(!supportedNode(version))throw new Error('Use Node.js '+minimumNodeVersion+' or a newer Node 24 release.');
 if(args.some(a=>!['--check','--skip-install'].includes(a)))throw new Error('Supported setup options: --check, --skip-install');
 const steps=args.includes('--skip-install')?[['run','build']]:[['ci','--ignore-scripts','--no-fund'],['run','build']];
 if(!args.includes('--check'))for(const step of steps){if(!process.env.npm_execpath)throw new Error('Run this command through npm run setup.');const r=run(process.execPath,[process.env.npm_execpath,...step],{cwd:root,stdio:'inherit'});if(r.error||r.status!==0)throw new Error('Setup failed at npm '+step.join(' '));}
 return{executed:!args.includes('--check'),steps,capability:'web-foundation',engineReady:false,minimumNodeVersion};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{
 if(process.argv[2]==='doctor'){let built=false;try{await access(new URL('../dist/web/index.html',import.meta.url));built=true;}catch{}const state=JSON.parse(await readFile(new URL('../plans/project-state.json',import.meta.url),'utf8'));console.log(JSON.stringify({nodeSupported:supportedNode(process.version),minimumNodeVersion,webAssetsBuilt:built,readiness:state.readiness,engineReady:state.core_ready,start:'npm start',next:'npm run plan -- next'},null,2));if(!built||!supportedNode(process.version))process.exitCode=1;}
 else console.log(JSON.stringify({...setup(process.argv.slice(3)),start:'npm start',note:'Full product usability requires the C30 workflow; complete OSS v1 requires C40.'},null,2));
}catch(e){console.error(e.message);process.exitCode=1;}}
