import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openSourceSession} from '../source-session.cjs';
import {anchored,beside} from '../capsule.cjs';
import {registerShortcut} from '../shortcut.cjs';
test('compact rail keeps its parked corner across orientation and monitor changes',()=>{
  const area={x:-1600,y:100,width:1600,height:900};
  const home={x:-170,y:170,width:136,height:78};
  assert.deepEqual(anchored(home,{width:352,height:44},area),{x:-386,y:170,width:352,height:44});
  assert.deepEqual(beside(home,{width:328,height:202},true,area),{x:-498,y:170,width:328,height:202});
  const bottom={x:-1500,y:930,width:352,height:44};
  assert.deepEqual(beside(bottom,{width:328,height:202},false,area),{x:-1500,y:728,width:328,height:202});
});
test('selected summon key is tried first and falls back to a registered combination',()=>{
  const attempted=[];
  const api={register(key){attempted.push(key);return key==='Ctrl+Alt+Space';}};
  assert.equal(registerShortcut(api,()=>{},'Control+Shift+Space'),'Ctrl+Alt+Space');
  assert.deepEqual(attempted,['Ctrl+Shift+Space','Alt+Space','Ctrl+Alt+Space']);
});

test('restart keeps only the last presented web address of its original active card',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'orvlet-last-source-'));
  t.after(()=>fs.rmSync(folder,{force:true,recursive:true}));
  const card={id:'primary',kind:'link',url:'https://example.test/start'};
  let enabled=true;
  const start=tasks=>openSourceSession(folder,tasks,()=>enabled);
  start([card]).remember(card,'https://example.test/next');
  const reopened=start([card]);
  assert.equal(reopened.restore(card,card.url),'https://example.test/next');
  assert.equal(start([]).restore(card,card.url),card.url);
  assert.equal(reopened.restore({...card,url:'https://example.test/edited'},'changed'),'changed');
  enabled=false;
  assert.equal(reopened.restore(card,card.url),card.url);
});

test('deliberate usage affects automatic order, with manual ordering, due timers and anonymous persistence',async()=>{
  const {taskRanking}=await import('../ui/task-ranking.mjs');
  const values=new Map();
  const storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
  let time=Date.now();
  const ranking=taskRanking(storage,()=>time);
  const tasks=[{id:'a',kind:'note',title:'secret phrase'},{id:'b',kind:'clock'},{id:'c',kind:'timer'}];
  ranking.remember(true);
  for(let i=0;i<5;i++){ranking.record(tasks[1],'control');time+=11000;}
  const rank=()=>ranking.ranked(tasks,new Map()).map(t=>t.id);
  assert.deepEqual(rank(),['b','a','c']);
  assert.doesNotMatch([...values.values()].join(''),/secret phrase/);
  tasks[2].deadline=time+3000;
  assert.deepEqual(rank(),['c','b','a']);
  ranking.manualOrder(true);
  assert.deepEqual(rank(),['a','b','c']);
  ranking.remember(false);
  assert.equal(values.has('orvlet-task-habits'),false);
});

test('a follow-up during planning replaces a stale answer and cannot replay a started write',async()=>{
  const {AdjustablePlan,createRequestRunner}=await import('../requests.mjs');
  const {createTask}=await import('../core.mjs');
  const card=createTask({kind:'note',title:'Notebook',text:'before'},'note');
  const stage=new AdjustablePlan(),calls=[],writes=[];
  let release,entered;
  const preparing=new Promise(resolve=>entered=resolve);
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async(_url,init)=>{
    const prompt=JSON.parse(JSON.parse(init.body).messages.at(-1).content).request;
    calls.push(prompt);
    if(calls.length===1){entered();await new Promise(resolve=>release=resolve);}
    return Response.json({choices:[{message:{content:JSON.stringify({kind:'note',title:'Notebook',text:prompt})}}]});
  };
  try{
    const memory={safeCardContext:task=>({kind:task.kind,title:task.title}),forgetRequest:()=>null,context:()=>null,append(){}};
    const run=createRequestRunner({profile:{load:()=>[card],forRequest:async()=>({endpoint:'https://example.test/v1/chat/completions',model:'fixture'})},memory,
      commit(task){writes.push(task);assert.equal(stage.append('do it again'),false);}});
    const result=run({prompt:'Prepare my list',taskId:card.id,requestId:'original'},new AbortController().signal,stage);
    await preparing;
    assert.equal(stage.append('Add the revised heading'),true);
    release();await result;
    assert.equal(calls.length,2);
    assert.deepEqual(writes.map(t=>t.text),['Prepare my list\n\nAdd the revised heading']);
    assert.equal(stage.append('Revise a finished operation'),false);
  } finally {globalThis.fetch=oldFetch;}
});
