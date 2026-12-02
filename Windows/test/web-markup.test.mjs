import test from 'node:test';
import assert from 'node:assert/strict';
import {compileWebMarkup} from '../web-markup.mjs';
const fields=[{label:'Departure'}],actions=[{label:'Next',key:'action2'}];
const html='<section class="times"><small data-bind="label1"></small><strong class="time" data-bind="reading1"></strong><button data-action="action1"></button><button data-action="action2"></button></section>';
test('bind every observed reading, keep stable action identity after another control disappears, and scope safe styles',()=>{
  const markup={html,css:'.times{display:grid;gap:8px}.time{font-size:28px;color:var(--accent)}'};
  const result=compileWebMarkup(markup,fields,actions);
  assert.deepEqual([...result.used],['action2']);
  assert.equal(result.tree[0].children.length,3);
  assert.deepEqual(result.rules,['.times{display:grid;gap:8px}', '.time{font-size:28px;color:var(--accent)}']);
  assert.equal(compileWebMarkup({html:'<b>07:00</b>'},fields,actions),null);
});
test('unsafe, unbound or invented markup falls back to the host layout and CSS cannot fetch data or escape the card',()=>{
  for(const body of ['<iframe src="file:///bad"></iframe>','<img src="https://example.org/a">','<style>.time{}</style>',
    '<button onclick="bad()">Click</button>','<button>Unbound</button>','<span data-bind="unknown"></span>','<p>Imaginary observation</p>',
    '<section style="inset:0"></section>','<strong data-bind="reading1"><p></p></strong>']){
    assert.equal(compileWebMarkup({html:html+body},fields,actions),null);
  }
  const {rules}=compileWebMarkup({html,css:':host{display:grid}.time{position:fixed;background:url(https://example.org/x);color:var(--muted);margin:-10px;constructor:broken} #other{display:flex}'},fields,actions);
  assert.deepEqual(rules,['.time{color:var(--muted)}']);
});
