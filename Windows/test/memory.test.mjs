import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory, safeForMemory } from '../memory.mjs';

function setup(t, options={}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'orvlet-memory-'));
  let instance = openMemory(folder,options);
  t.after(() => { instance.close(); fs.rmSync(folder,{ recursive:true,force:true }); });
  return { get memory() { return instance; }, reopen() {
    instance.close(); instance=openMemory(folder,options); return instance;
  } };
}
function progress(memory,id,count) {
  for (let n=1;n<=count;n++) memory.append(id,{role:'user',text:'Draft update '+n,id:'update-'+n});
}
function condensation(_instructions, { messages }) {
  const changes = [];
  for (const m of messages) {
    if (m.text.includes('currency')) changes.push({operation:'upsert',kind:'constraint',topic:'Currency',source:m.source,quote:m.text});
    if (m.text.includes('Hong Kong stocks')) changes.push({operation:'upsert',kind:'constraint',topic:'Market',source:m.source,quote:'Hong Kong stocks'});
  }
  return {changes};
}

test('old cards migrate once; verified corrections and another task stay separate after restart',async t=>{
  const submitted = [];
  const run=setup(t,{ summarize:(instructions,payload)=>{submitted.push(payload);return condensation(instructions,payload);} });
  const m=run.memory;
  const old={id:'portfolio',title:'Portfolio',kind:'note',prompt:'Use HKD as currency.'};
  m.seed([old]);
  m.seed([old]);
  assert.equal(m.history(old.id).length,1);
  m.append(old.id,{role:'user',text:'Only Hong Kong stocks'});
  progress(m,old.id,15);
  m.append(old.id,{role:'user',text:'Use USD as currency.',id:'updated-currency'});
  m.append(old.id,{role:'assistant',text:'Possibly a Toronto market preference.'});
  m.append('weather',{role:'user',text:'Wind in Tokyo'});
  for(let n=0;n<22;n++)m.append(old.id,{role:'user',text:'Review row '+n});
  await m.compact(old.id);
  const restored=run.reopen();
  const ctx=restored.context(old.id);
  assert.equal(ctx.recent.length,12);
  assert.deepEqual(new Set(ctx.facts.map(f=>f.quote)),new Set(['Hong Kong stocks','Use USD as currency.']));
  assert.ok(!JSON.stringify(ctx).includes('Use HKD'));
  assert.ok(!JSON.stringify(submitted).includes('Wind in Tokyo'));
  assert.ok(!JSON.stringify(submitted).includes('Toronto market preference'));
  const original=restored.context(old.id,'What currency did I use originally?');
  assert.match(JSON.stringify(original.pending),/HKD/);
  assert.equal(restored.forgetRequest(old.id,'forget currency'),"I’ve forgotten that requirement.");
  assert.ok(!JSON.stringify(restored.context(old.id,'what currency originally?')).includes('as currency'));
  assert.equal(restored.append(old.id,{role:'user',text:'Use USD as currency.',id:'updated-currency'}),false);
  restored.seed([old]);
  assert.deepEqual(restored.safeCardContext({...old,title:old.prompt,text:old.prompt}),{kind:'note'});
  assert.ok(JSON.stringify(restored.context(old.id)).includes('Hong Kong stocks'));
  restored.append(old.id,{role:'user',text:'Use CAD as currency.'});
  assert.match(JSON.stringify(restored.context(old.id)),/CAD/);
  assert.match(JSON.stringify(restored.context('weather')),/Wind in Tokyo/);
  assert.equal(run.reopen().history(old.id).some(r=>r.text==='Use HKD as currency.'),false);
});

test('rejected model proposals and model outages leave the batch available to retry',async t=>{
  let mode='unavailable';
  const run=setup(t,{summarize:(instructions,payload)=>{
    const first=payload.messages[0];
    if(mode==='unavailable')throw Error('offline');
    if(mode==='wrongSource')return{changes:[{operation:'upsert',kind:'constraint',topic:'Currency',source:'foreign',quote:first.text}]};
    if(mode==='fabrication')return{changes:[{operation:'upsert',kind:'constraint',topic:'Currency',source:first.source,quote:'new text'}]};
    if(mode==='notVerified')return{changes:[{operation:'upsert',kind:'result',topic:'Receipt',source:first.source,quote:first.text}]};
    return condensation(instructions,payload);
  }});
  run.memory.append('a',{role:'user',text:'Use HKD as currency.'});
  progress(run.memory,'a',12);
  for(const rejected of ['unavailable','wrongSource','fabrication','notVerified']){
    mode=rejected;
    await assert.rejects(run.memory.compact('a'));
    assert.equal(run.memory.review().some(r=>r.kind==='fact'),false);
    assert.match(JSON.stringify(run.memory.context('a').pending),/HKD/);
  }
  mode='ok';await run.memory.compact('a');
  assert.equal(run.memory.context('a').facts[0].quote,'Use HKD as currency.');
});

test('clearing while a summary is running prevents stale completion and legacy reseeding',async t=>{
  let resolve;
  let payload;
  const run=setup(t,{now:()=>1000,summarize:(_instructions,data)=>{payload=data;return new Promise(r=>{resolve=r;});}});
  const card={id:'a',title:'Home',kind:'note',prompt:'Use HKD as currency.'};
  run.memory.seed([card]);
  progress(run.memory,'a',13);
  const job=run.memory.compact('a');
  run.memory.clearTask('a');
  resolve(condensation('',payload));
  await job;
  assert.equal(run.memory.append('a',{role:'tool',text:'Older verified result',startedAt:900}),false);
  const restored=run.reopen();
  restored.seed([card]);
  assert.deepEqual(restored.history('a'),[]);
  assert.deepEqual(restored.context('a').facts,[]);
  restored.append('a',{role:'user',text:'New request',startedAt:1100});
  assert.equal(restored.history('a').length,1);
  restored.clearAll();restored.seed([card]);
  assert.deepEqual(restored.review(),[]);
});

test('retention and model-context bytes remain bounded and sensitive inputs never reach recall',async t=>{
  const payloads=[];
  const run=setup(t,{summarize:(_,payload)=>{payloads.push(payload);return{changes:[]};}});
  for(const text of ['bank account 54321','请输入密码','https://example.org/secret','code owner@example.org','token: fixture','C:\\Users\\Example']){
    assert.equal(safeForMemory(text),false);
    assert.equal(run.memory.append('a',{role:'user',text}),false);
  }
  for(let n=0;n<512;n++)run.memory.append('a',{role:'user',text:('旧的项目进度与计划 '.repeat(100))+n});
  const ctx=run.memory.context('a','计划');
  assert.equal(run.memory.history('a').length,500);
  assert.equal(ctx.coverageGap,true);
  assert.ok(Buffer.byteLength(JSON.stringify(ctx.facts)+JSON.stringify(ctx.pending))<=2404);
  assert.ok(Buffer.byteLength(JSON.stringify(ctx.recent))<=16064);
  assert.equal(ctx.recent.length<=12,true);
  await run.memory.compact('a');
  assert.ok(payloads.length>0);
  assert.ok(payloads.every(p=>p.messages.length<=24));
  assert.ok(!JSON.stringify(payloads).includes('owner@example.org'));
  assert.deepEqual(run.memory.safeCardContext({id:'a',kind:'bill',title:'Private salary',amount:800}),{kind:'bill'});
});

test('site observations match the specific route, client and session and exclude URL secrets',t=>{
  let time=1000;
  const run=setup(t,{now:()=>time});
  const url='https://example.org/favorites';
  const browser={client:'Chromium-1',session:'profile-1',persistent:true};
  const event={taskId:'a',url,profile:browser,status:'loginRequired'};
  assert.equal(run.memory.observeSite({...event,url:url+'?session=example'}),false);
  assert.equal(run.memory.observeSite({...event,url:url+'/person123'}),false);
  run.memory.observeSite(event);
  const reopened=run.reopen();
  assert.equal(reopened.siteHint(url+'?utm_source=fixture',browser).status,'loginRequired');
  assert.equal(reopened.siteHint('https://example.org/library',browser),null);
  assert.equal(reopened.siteHint(url,{...browser,session:'other'}),null);
  assert.equal(reopened.siteHint(url,{...browser,client:'Chromium-2'}),null);
  assert.equal(reopened.siteHint(url,{client:'api'}),null);
  const guest={client:'Chromium-1',session:'guest-1',persistent:false};
  reopened.observeSite({...event,profile:guest});
  assert.equal(reopened.siteHint(url,guest).status,'loginRequired');
  const next=run.reopen();
  assert.equal(next.siteHint(url,guest),null);
  time+=2;
  next.observeSite({...event,taskId:'b',status:'success',checkedAt:time});
  assert.equal(next.siteHint(url,browser),null);
  next.observeSite({...event,checkedAt:time-1});
  assert.equal(next.siteHint(url,browser),null);
  time++;
  next.observeSite(event);
  next.observeSite({...event,taskId:'b'});
  next.clearTask('a');
  assert.equal(next.siteHint(url,browser).status,'loginRequired');
  const saved=next.review().find(r=>r.kind==='site');
  next.forget({id:saved.id});
  next.observeSite({...event,taskId:'b',checkedAt:time-1});
  assert.equal(next.siteHint(url,browser),null);
  time++;
  next.observeSite({...event,taskId:'b'});
  time+=86400001;
  assert.equal(next.siteHint(url,browser),null);
  assert.equal(next.review().length,0);
});

test('pausing memory survives restart and excludes exchanges, site observations and old summaries',async t=>{
  let time = 1000;
  let finish;
  let calls = 0;
  const run = setup(t,{now:()=>time, summarize:(_instructions,payload)=>{
    calls++;
    return new Promise(resolve=>{ finish=()=>resolve(condensation('',payload)); });
  }});
  const before = {id:'a',title:'Portfolio',prompt:'Use CAD as currency.'};
  const paused = {id:'b',title:'Finish sample',prompt:'Choose the matte finish.'};
  const site = {taskId:'a',url:'https://example.org/library',status:'loginRequired'};
  run.memory.seed([before]); progress(run.memory,'a',13);
  run.memory.observeSite(site);
  const job = run.memory.compact('a');
  assert.equal(calls,1);
  assert.equal(run.memory.setEnabled(false),false);
  finish();
  await job;
  assert.equal(run.memory.review().some(item=>item.kind==='fact'),false);
  const m = run.reopen();
  assert.equal(m.isEnabled(),false);
  assert.ok(m.history('a').length>0);
  assert.deepEqual(m.context('a').recent,[]);
  assert.equal(m.siteHint(site.url),null);
  m.seed([paused]);
  assert.equal(m.append('b',{role:'user',text:'Never store this message.'}),false);
  assert.equal(m.observeSite({...site,taskId:'b'}),false);
  await m.compact('a');
  assert.equal(calls,1);
  time+=10;
  m.setEnabled(true);
  m.seed([paused]);
  assert.equal(m.append('b',{role:'tool',text:'A late result',startedAt:time-5}),false);
  assert.equal(m.observeSite({...site,taskId:'b',checkedAt:time-5}),false);
  assert.deepEqual(m.history('b'),[]);
  assert.equal(m.siteHint(site.url).status,'loginRequired');
  assert.equal(m.append('b',{role:'user',text:'Start here.',startedAt:time+1}),true);
  assert.equal(run.reopen().history('b').length,1);
});

test('forgetting a phrase removes assistant echoes and facts derived from the original message',async t=>{
  const run = setup(t,{summarize:condensation});
  const m = run.memory;
  m.append('sample',{role:'user',text:'Remember to use a satin finish.'});
  m.append('sample',{role:'assistant',text:'Your material should have a satin finish.'});
  m.forgetRequest('sample','Forget satin finish');
  assert.doesNotMatch(JSON.stringify(m.context('sample')),/satin finish/i);
  m.append('sample',{role:'user',text:'The atlas shortlist should only include Hong Kong stocks.'});
  progress(m,'sample',12);
  await m.compact('sample');
  assert.match(JSON.stringify(m.context('sample').facts),/Hong Kong stocks/);
  m.forgetRequest('sample','Forget atlas shortlist');
  assert.doesNotMatch(JSON.stringify(run.reopen().review()),/Hong Kong stocks/);
});

test('recalling an old long message selects its relevant paragraph and keeps escaped context bounded',t=>{
  const {memory} = setup(t);
  const original = 'Other workshop observations. '.repeat(100) + '\nFor the varnish, choose satin.';
  memory.append('sample',{role:'user',text:original});
  for (let i=0; i<12; i++) memory.append('sample',{role:'user',text:('."\t'.repeat(700)) + i});
  const context = memory.context('sample','Which varnish did I originally choose?');
  assert.match(context.pending[0].text,/For the varnish, choose satin/);
  assert.ok(Buffer.byteLength(JSON.stringify(context.recent)) <= 16000);
});
