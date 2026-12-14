import {execFileSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
export async function packageSource(destination,commit,repo=root){
 if(!/^[a-f0-9]{40}$/.test(commit))throw Error('Exact Git commit required');
 const actual=execFileSync('git',['rev-parse',commit+'^{commit}'],{cwd:repo,encoding:'utf8'}).trim();
 if(actual!==commit)throw Error('Source commit mismatch');
 const raw=execFileSync('git',['archive','--format=tar','--prefix=privattice-source/',commit],{cwd:repo,maxBuffer:128*1024*1024});
 const bytes=gzipSync(raw,{level:9,mtime:0});await writeFile(destination,bytes,{flag:'wx',mode:0o644});
 return {commit,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(process.argv.length!==3)throw Error('Usage: node scripts/package-source.mjs /absolute/new-source.tar.gz');
 const commit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 console.log(JSON.stringify(await packageSource(resolve(process.argv[2]),commit)));
}
