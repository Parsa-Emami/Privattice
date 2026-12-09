import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLaunchConfig } from './start-local.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const readJson=async path=>JSON.parse(await readFile(resolve(root,path),'utf8'));
export async function verifyC03Fixtures(){
 const manifest=await readJson('tests/fixtures/privattice/C03/manifest.json');
 if(manifest.schema_version!==1||manifest.commit!=='C03'||manifest.provenance?.license!=='Apache-2.0'||manifest.provenance?.contains_real_customer_data!==false)throw new Error('C03 fixture manifest identity or license is invalid.');
 if(!Array.isArray(manifest.fixtures)||manifest.fixtures.length!==6)throw new Error('C03 fixture manifest must contain six versioned fixtures.');
 const results=[];
 for(const fixture of manifest.fixtures){
  if(fixture.provenance!=='repository_authored_synthetic'||fixture.license!=='Apache-2.0')throw new Error('Fixture provenance/license is invalid: '+fixture.id);
  const bytes=await readFile(resolve(root,fixture.path));
  const digest='sha256:'+createHash('sha256').update(bytes).digest('hex');
  if(digest!==fixture.sha256)throw new Error('Fixture SHA-256 mismatch: '+fixture.id);
  const value=JSON.parse(bytes.toString('utf8'));
  if(fixture.id==='snapshot-positive'){
   const ids=new Set(value.entities.map(x=>x.id));
   if(value.entities.length!==3||value.relationships.length!==2||value.relationships.some(x=>!ids.has(x.from)||!ids.has(x.to)||!x.provenance))throw new Error('Positive inventory snapshot does not satisfy the C01 reference shape.');
  }else if(fixture.id==='snapshot-negative'){
   const ids=new Set(value.entities.map(x=>x.id));
   if(!value.relationships.some(x=>!ids.has(x.to))||!value.relationships.some(x=>!x.provenance))throw new Error('Negative inventory snapshot no longer contains its expected invalid references.');
  }else{
   const expected={
    'launch-valid':null,
    'launch-invalid-host':'ENGINE_BIND_NOT_LOOPBACK',
    'launch-port-collision':'ENGINE_WEB_PORT_COLLISION',
    'launch-provider-unavailable':'REQUIRED_PROVIDER_UNAVAILABLE'
   }[fixture.id];
   if(expected===null){validateLaunchConfig(value);}
   else{
    try{validateLaunchConfig(value);throw new Error('Expected fixture rejection was not raised: '+fixture.id);}
    catch(error){if(error.code!==expected)throw new Error('Fixture '+fixture.id+' returned '+(error.code||error.message)+'; expected '+expected);}
   }
  }
  results.push({id:fixture.id,sha256:digest,role:fixture.role});
 }
 return{passed:true,count:results.length,results};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{console.log(JSON.stringify(await verifyC03Fixtures(),null,2));}
 catch(error){console.error(error.message);process.exitCode=1;}
}
