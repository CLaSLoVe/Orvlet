// The WebAssembly interpreter gets only serialized task input. No host functions
// are added to its context. Running in a worker keeps the desktop process responsive.
const {newQuickJSWASMModuleFromVariant} = require('quickjs-emscripten-core');
const variant = require('@jitl/quickjs-singlefile-cjs-release-sync').default;
const {parentPort,workerData} = require('node:worker_threads');

async function execute() {
  const wasm = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = wasm.newRuntime();
  runtime.setMemoryLimit(16*1024*1024);
  runtime.setMaxStackSize(256*1024);
  const deadline = Date.now()+3000;
  runtime.setInterruptHandler(()=>Date.now()>=deadline);
  const context = runtime.newContext();
  try {
    const {code,input,state}=workerData;
    const literal=value=>JSON.stringify(JSON.stringify(value));
    const expression='JSON.stringify(Function("input","state",'+JSON.stringify('"use strict";\n'+code)+')('+
      'JSON.parse('+literal(input)+'),JSON.parse('+literal(state)+')))';
    const result=context.evalCode(expression);
    if (result.error) {
      const e=context.dump(result.error);
      result.error.dispose();
      throw Error(String(e?.message||'Task calculation failed').slice(0,300));
    }
    try {
      if(context.typeof(result.value)!=='string') throw Error('The task action must return a JSON value.');
      const text=context.getString(result.value);
      if (Buffer.byteLength(text)>262144) throw Error('The calculation returned too much data.');
      return JSON.parse(text);
    } finally {result.value.dispose();}
  } finally {context.dispose();runtime.dispose();}
}
execute().then(value=>parentPort.postMessage({value}),e=>parentPort.postMessage({error:e.message}));
