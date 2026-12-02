const {Worker} = require('node:worker_threads');
const fs=require('node:fs');
const path=require('node:path');

async function runTaskCode(code,input={},state={},{signal}={}) {
  signal?.throwIfAborted();
  if(typeof code!=='string' || Buffer.byteLength(code)>32768 || Buffer.byteLength(JSON.stringify([input,state]))>262144)
    throw Error('The calculation exceeds the task size limit.');
  const bundled=path.join(__dirname,'task-engine.cjs');
  const engine=fs.existsSync(bundled)?bundled:path.join(__dirname,'tools','task-engine.cjs');
  const worker=new Worker(engine,{workerData:{code,input,state}});
  try {
    return await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('The task calculation timed out.')),5500);
      const cancel=()=>reject(signal.reason);
      signal?.addEventListener('abort',cancel,{once:true});
      worker.once('error',reject);
      worker.once('message',message=>message.error?reject(Error(message.error)):resolve(message.value));
      worker.once('exit',()=>{clearTimeout(timeout);signal?.removeEventListener('abort',cancel);reject(Error('The task calculation stopped.'));});
    });
  } finally {await worker.terminate();}
}
module.exports={runTaskCode};
