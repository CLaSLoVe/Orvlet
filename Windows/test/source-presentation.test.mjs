import { EventEmitter } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSourcePresenter } from '../source-panel.cjs';

test('returning to tasks or choosing a second source takes precedence over a slow first source', async () => {
  const presenter=createSourcePresenter(()=>{});
  const shown=[];
  const startSlow = () => {
    let release;
    const opened=presenter.open(async stillRequested=>{
      await new Promise(resolve=>{ release=resolve; });
      if (stillRequested()) shown.push('first');
    });
    return async () => { release(); await opened; };
  };
  const completeFirst=startSlow();
  await presenter.open(async stillRequested=>{ if(stillRequested()) shown.push('second'); });
  await completeFirst();
  const completeAfterReturn=startSlow();
  assert.equal(presenter.dismiss(),true);
  await completeAfterReturn();
  assert.deepEqual(shown,['second']);
});

test('switching between source windows keeps the task window covered until the user returns', () => {
  const changes=[];
  const presenter=createSourcePresenter(covered=>changes.push(covered));
  function panel() {
    const win=new EventEmitter();
    win.visible=false;
    win.isDestroyed=()=>false;
    win.hide=()=>{
      win.visible=false;
      win.emit('hide');
    };
    return presenter.wrap({win,show:()=>{win.visible=true;}},()=>({width:320,height:220}));
  }
  const first=panel(),second=panel();
  first.show();
  second.show();
  assert.equal(first.win.visible,false);
  assert.equal(second.win.visible,true);
  first.win.emit('closed');
  second.show();
  assert.deepEqual(changes,[true]);
  presenter.dismiss();
  assert.equal(second.win.visible,false);
  assert.deepEqual(changes,[true,false]);
  first.show();
  first.win.emit('closed');
  assert.equal(presenter.current,null);
  assert.deepEqual(changes,[true,false,true,false]);
});
