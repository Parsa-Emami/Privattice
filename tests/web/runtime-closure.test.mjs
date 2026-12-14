import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {probeLoopbackListener,waitForRuntimePortsClosed} from '../helpers/runtime-closure.mjs';

test('live listener cannot be misclassified as closed merely because HTTP is unavailable',async()=>{
 const server=createServer(socket=>socket.destroy());
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const port=server.address().port;
 try{
  assert.equal(await probeLoopbackListener(port),'listening');
  await assert.rejects(waitForRuntimePortsClosed([port],{timeoutMs:200,intervalMs:20}),/shutdown not established/);
 }finally{await new Promise(resolve=>server.close(resolve));}
 assert.equal(await probeLoopbackListener(port),'refused');
 await waitForRuntimePortsClosed([port],{timeoutMs:2000,intervalMs:20});
});
