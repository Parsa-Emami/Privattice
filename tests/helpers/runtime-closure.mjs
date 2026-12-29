import {createConnection} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';

// A failed HTTP request can mean timeout/reset while a listener is still open.
// Only a refused new TCP connection is evidence that no listener accepted it.
export function probeLoopbackListener(port, timeoutMs=300){
 return new Promise(resolve=>{
  const socket=createConnection({host:'127.0.0.1',port});
  const finish=result=>{socket.destroy();resolve(result);};
  socket.once('connect',()=>finish('listening'));
  socket.once('error',error=>finish(error.code==='ECONNREFUSED'?'refused':'unknown'));
  socket.setTimeout(timeoutMs,()=>finish('unknown'));
 });
}

export async function waitForRuntimePortsClosed(ports,{timeoutMs=12000,intervalMs=100,consecutive=3}={}){
 if(!ports.length||!ports.every(p=>Number.isInteger(p)&&p>0&&p<=65535)||consecutive<2||intervalMs<1||timeoutMs<1)throw Error('Invalid shutdown probe configuration');
 const deadline=performance.now()+timeoutMs;
 let refused=0;
 while(performance.now()<deadline){
  const results=await Promise.all(ports.map(p=>probeLoopbackListener(p)));
  if(results.every(result=>result==='refused')){
   if(++refused>=consecutive)return;
  }else refused=0;
  await delay(intervalMs);
 }
 throw Error('Runtime shutdown not established: listeners still active or probe inconclusive');
}
