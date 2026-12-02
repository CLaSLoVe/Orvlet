import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {openMethodStore} from '../method-store.mjs';
import {createRequestRunner} from '../requests.mjs';

const counter={kind:'workspace',title:'Stitch counter',fields:[{key:'step',label:'Increment',type:'number'}],
  outputs:[{key:'stitches',label:'Stitches',type:'value'}],actions:[{key:'add',label:'Add stitches',code:'return {stitches:state.stitches+input.step}'}],
  state:{step:2,stitches:0},compactKey:'stitches'};
const calc={kind:'calculator',title:'Reading time',inputs:[{id:'pages',label:'Pages',value:60},{id:'speed',label:'Speed',value:20,unit:'pages/hour'}],
  results:[{label:'Time',tokens:['pages','speed','/'],unit:'h'}]};
function temporary(t) {
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'orvlet-methods-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  return folder;
}

test('reopens original interfaces by exact request or name, rebinds new amounts and never stores requests or credentials', t=>{
  const folder=temporary(t);
  let language='English';
  let store=openMethodStore(folder,()=>language);
  const prompt='Estimate reading time for 60 pages at 20 pages/hour';
  store.remember(prompt,calc,0);
  store.remember('Make a knitting tracker',counter,0);
  store.remember('Use my API key sk-oouta674000',calc,0);
  store.remember('Personal calculator',{...calc,title:'Medical history'},0);
  store.remember('Local workspace',{...counter,initialize:'return {api_key:"private-fixture-key"}'},0);
  assert.equal(store.count(),2);
  assert.doesNotMatch(fs.readFileSync(path.join(folder,'saved-interfaces.json'),'utf8'),/Estimate reading time for|private-fixture-key|oouta/);
  store=openMethodStore(folder,()=>language);
  assert.deepEqual(store.match('Estimate reading time for 120 pages at 30 pages/hour').inputs.map(i=>i.value),[120,30]);
  const restored=store.match('reuse Stitch counter');
  restored.state.stitches=99;
  assert.equal(store.match('Make a knitting tracker').state.stitches,0);
  const descriptor=store.catalogue().find(m=>m.title==='Reading time');
  assert.ok(!JSON.stringify(store.catalogue()).includes('return {'));
  assert.throws(()=>store.instantiate(descriptor.id,{pages:4}),/every saved input/);
  assert.equal(store.instantiate(descriptor.id,{pages:12,speed:3}).inputs[1].value,3);
  language='中文';assert.equal(store.match(prompt),undefined);assert.deepEqual(store.catalogue(),[]);
  store.clear();store.remember(prompt,calc,0);assert.equal(store.count(),0);
  assert.equal(openMethodStore(folder).count(),0);
});

test('an edited card and its new offline copy have independent identities, values and reset lifecycles',async t=>{
  const methods=openMethodStore(temporary(t));
  const cards=[],calls=[];
  const prompt='Make a knitting tracker';
  const profile={load:()=>structuredClone(cards),forDecisions:async()=>{calls.push('route');return '';},
    forRequest:async()=>({model:'fixture',key:'fixture',endpoint:'https://fixture.example/v1/chat/completions'})};
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    const message=JSON.parse(JSON.parse(init.body).messages.at(-1).content);
    calls.push('planner');
    return Response.json({choices:[{message:{content:JSON.stringify(message.methods
      ? {kind:'reuse',id:message.methods[0].id,values:{step:3}} : counter)}}]});
  });
  const memory={append(){},safeCardContext:task=>({title:task.title})};
  const run=createRequestRunner({profile,methods,memory,commit:card=>cards.push(card)});
  async function add(prompt){return run({prompt,requestId:randomUUID()},new AbortController().signal);}
  await add(prompt);
  cards[0].state={step:8,stitches:40};
  calls.length=0;
  await add(prompt);
  assert.deepEqual(calls,[]);
  assert.equal(cards[1].state.stitches,0);assert.equal(cards[1].state.step,2);
  assert.notEqual(cards[0].id,cards[1].id);assert.notEqual(cards[0].title,cards[1].title);
  await add('Track loops and increment by three');
  assert.deepEqual(calls,['route','planner']);assert.deepEqual(cards[2].state,{step:3,stitches:0});
  assert.equal(methods.count(),1);
  assert.equal(methods.match('Reuse Stitch counter').state.step,2);
  methods.clear();
  assert.deepEqual(cards[0].state,{step:8,stitches:40});
});

test('explicit presentation defaults persist by subject, affect new cards and clear with saved interfaces',async t=>{
  const {nativePresentation,requestedRule}=await import('../presentation-rules.mjs');
  const folder=temporary(t);
  const methods=openMethodStore(folder);
  const run=createRequestRunner({profile:{load:()=>[]},methods,memory:{},commit(){throw Error('Unexpected task');}});
  for(const text of ['以后天气卡片都用华氏显示','For all weather cards, show Fahrenheit']) {
    assert.ok((await run({prompt:text,requestId:randomUUID()},new AbortController().signal)).message);
  }
  assert.equal(requestedRule('Show the temperature for this weather card'),undefined);
  assert.equal(nativePresentation({kind:'weather',unit:'C'},'Forecast for Tokyo',methods.rules()).unit,'F');
  assert.equal(nativePresentation({kind:'weather',unit:'C'},'Forecast for Tokyo in Celsius',methods.rules()).unit,'C');
  await run({prompt:'For all weather cards, use Celsius',requestId:randomUUID()},new AbortController().signal);
  assert.equal(methods.rules().filter(r=>r.subject==='weather').length,1);
  assert.equal(openMethodStore(folder).rules().at(-1).instruction,'use Celsius');
  assert.throws(()=>methods.saveRule({subject:'weather',instruction:'show API key'}),/private/);
  methods.clear();assert.deepEqual(openMethodStore(folder).rules(),[]);
});

test('web designs save binding names without page readings or query secrets and request an actual source',t=>{
  const folder=temporary(t),store=openMethodStore(folder);
  const layout={readOnly:true,fields:[{op:'read',role:'text',label:'Departure',near:true}],
    actions:[{op:'click',role:'button',label:'Next'}]};
  const prompt='Read Departure at https://example.org/one';
  store.rememberWeb(prompt,'Departure',{sourceURL:'https://example.org/one',layout,readings:['sensitive-station-observation']},0);
  const method=store.matchWeb('Reuse Departure on https://example.org/two');
  assert.equal(method.url,'https://example.org/two');assert.deepEqual(method.layout.fields,layout.fields);
  assert.deepEqual(store.matchWeb(prompt).layout.actions,layout.actions);
  assert.doesNotMatch(fs.readFileSync(path.join(folder,'saved-interfaces.json'),'utf8'),/sensitive-station-observation/);
  assert.equal(store.matchWeb('Read the next departure instead'),undefined);
});

test('the existing planner receives only the explicit cross-card display rule when designing a different task',async t=>{
  const methods=openMethodStore(temporary(t)),cards=[],calls=[];
  const profile={load:()=>[],forDecisions:async()=>'',forRequest:async()=>({model:'fixture',key:'model-key',endpoint:'https://fixture.example/v1/chat/completions'})};
  const run=createRequestRunner({methods,profile,memory:{append(){}},commit:c=>cards.push(c)});
  const send=prompt=>run({prompt,requestId:randomUUID()},new AbortController().signal);
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    const payload=JSON.parse(JSON.parse(init.body).messages.at(-1).content);
    calls.push(payload);
    return Response.json({choices:[{message:{content:JSON.stringify(counter)}}]});
  });
  await send('For all knitting cards, show the stitch total first');
  assert.equal(cards.length,0);assert.equal(calls.length,0);
  await send('Build a counter for knitting sleeves');
  assert.deepEqual(calls[0].presentation,[{subject:'knitting',instruction:'show the stitch total first'}]);
  assert.doesNotMatch(JSON.stringify(calls[0]),/model-key|return \{/);
  assert.equal(cards.length,1);
});
