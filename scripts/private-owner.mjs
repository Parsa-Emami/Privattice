import {randomBytes,createHash} from 'node:crypto';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
const [path,tenant]=process.argv.slice(2);
if(process.argv.length!==4||!path||!isAbsolute(path)||!tenant||!/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/.test(tenant))throw new Error('Usage: node scripts/private-owner.mjs /absolute/private-policy.json tenant:example');
const token=randomBytes(32).toString('hex');
const policy={schema_version:1,tenant_id:tenant,token_sha256:createHash('sha256').update(token).digest('hex'),expires_at:new Date(Date.now()+12*60*60*1000).toISOString()};
const file=await open(path,'wx',0o600);
try{await file.writeFile(JSON.stringify(policy,null,2)+'\n');await file.sync();}finally{await file.close();}
console.log('Local owner credential (shown once; keep private): '+token);
