import test from 'node:test';
import assert from 'node:assert/strict';
import {applyWorkspace} from '../workspace-actions.mjs';

const card={
  kind:'workspace',title:'Stitches',compactKey:'total',
  fields:[{type:'number',key:'step',label:'Step'}],
  outputs:[{type:'value',key:'total',label:'Total'}],
  state:{step:2,total:5},initialize:'',
  actions:[{key:'next',label:'Add',code:'return {total:state.total+input.step};'}],
};

test('a generated control runs with only its declared inputs and current card state',async()=>{
  const updated=await applyWorkspace(card,'next',{step:3,total:10000,other:true});
  assert.deepEqual(updated.state,{step:3,total:8});
  assert.deepEqual(card.state,{step:2,total:5});
  await assert.rejects(applyWorkspace(card,'missing',{step:3}),/no longer available/);
  await assert.rejects(applyWorkspace(card,'next',{step:'invalid'}),/Check the value/);
});

test('local calculations have no host API for files, processes, or network',async()=>{
  const reporting={...card,actions:[{key:'check',label:'Check',code:
    'return {host:[typeof process,typeof require,typeof fetch,typeof XMLHttpRequest,typeof window]};'}]};
  const result=await applyWorkspace(reporting,'check',{step:1});
  assert.deepEqual(result.state.host,Array(5).fill('undefined'));
});
