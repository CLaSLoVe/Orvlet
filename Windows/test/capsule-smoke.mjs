import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkCapsule({app,page,report}) {
  const rail=app.windows().find(p=>p.url().endsWith('/ui/capsule.html'));
  assert.ok(rail,'The app must start with a task strip.');
  const first=rail.locator('.task').first();
  await first.waitFor({state:'attached'});
  const id=await first.getAttribute('data-id');
  await rail.waitForFunction(()=>document.querySelectorAll('.task').length>=2);
  await first.hover();
  await rail.waitForFunction(()=>innerWidth===136);
  const tasks=await page.evaluate(()=>window.orvlet.load());
  const visible=tasks.filter(t=>!t.hiddenFromStrip);
  assert.equal(await rail.locator('.task').count(),Math.min(3,visible.filter(t=>t.kind!=='timer').length+Number(visible.some(t=>t.kind==='timer'))));
  const prefs=await page.evaluate(()=>window.orvlet.preferences());
  try {
    await page.evaluate(()=>window.orvlet.updatePreferences({compactLayout:'horizontal',compactTaskLimit:1}));
    await rail.waitForFunction(()=>document.documentElement.classList.contains('horizontal') && document.querySelectorAll('.task').length===1);
    assert.equal(await rail.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  } finally {
    await page.evaluate(prefs=>window.orvlet.updatePreferences({compactLayout:prefs.compactLayout,compactTaskLimit:prefs.compactTaskLimit}),prefs);
  }
  await rail.waitForFunction(()=>!document.documentElement.classList.contains('horizontal') && document.querySelectorAll('.task').length>=2);
  await rail.screenshot({path:path.join(report,'compact-strip.png')});
  await first.locator('.item').click();
  await page.waitForFunction(()=>document.body.dataset.shell==='detail');
  assert.equal(await page.locator('.task[data-capsule-detail]').getAttribute('data-id'),id);
  await page.getByRole('button',{name:'Keep open'}).click();
  await page.waitForFunction(()=>document.getElementById('keep-open').getAttribute('aria-pressed')==='true');
  const commandWindow=app.waitForEvent('window',{timeout:5000});
  await page.evaluate(()=>window.orvlet.capsuleAction('compose'));
  const command=await commandWindow;
  await command.locator('#request').fill('Unsent draft');
  assert.equal(await page.locator('.task[data-capsule-detail]').getAttribute('data-id'),id);
  assert.equal(await page.locator('#keep-open').getAttribute('aria-pressed'),'true');
  await command.screenshot({path:path.join(report,'command-panel.png')});
  await page.screenshot({path:path.join(report,'pinned-card.png')});
  const closed=command.waitForEvent('close',{timeout:5000});
  await command.keyboard.down('Escape').catch(error=>{if(!command.isClosed())throw error;});
  await closed;
  await page.locator('#pinned-tasks').click();
  await page.waitForFunction(()=>document.body.dataset.shell==='shelf');
  await page.locator('#pinned-tasks').click();
  await page.waitForFunction(()=>document.body.dataset.shell==='detail' && document.querySelector('#keep-open').getAttribute('aria-pressed')==='true');
  assert.equal(await page.locator('.task[data-capsule-detail]').getAttribute('data-id'),id);
  await page.locator('#pinned-tasks').click();
  await page.waitForFunction(()=>document.body.dataset.shell==='shelf');
  await page.getByRole('button',{name:'Edit tasks',exact:true}).click();
  assert.ok(await page.locator('#tasks .edit-row').first().isVisible());
  await page.getByRole('button',{name:'Done',exact:true}).click();
  const reopened=app.waitForEvent('window',{timeout:5000});
  await rail.locator('#ask').click();
  const next=await reopened;
  await next.locator('#request').waitFor({state:'attached'});
  assert.equal(await next.locator('#request').inputValue(),'Unsent draft');
  await next.locator('#request').fill('');
  const secondClose=next.waitForEvent('close',{timeout:5000});
  await next.keyboard.down('Escape').catch(error=>{if(!next.isClosed())throw error;});
  await secondClose;
  await page.locator('#settings-open').click();
  await page.locator('#settings').waitFor({state:'visible'});
  const frame=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/ui/index.html')).getBounds());
  assert.deepEqual([frame.width,frame.height],[520,710]);
  await page.locator('#settings-back').click();
  await page.waitForFunction(()=>document.body.dataset.shell==='shelf');
  // A slow source read lets us operate the real command windows while an earlier task is pending.
  await app.evaluate(()=>{
    const original=globalThis.fetch;
    globalThis.releaseCapsuleRate=null;
    globalThis.fetch=(url,init)=>{
      if(!String(url).endsWith('/v2/rate/CHF/SGD')) return original(url,init);
      return new Promise((resolve,reject)=>{
        globalThis.releaseCapsuleRate=()=>resolve(Response.json({base:'CHF',quote:'SGD',rate:1.42,date:new Date().toISOString().slice(0,10)}));
        init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
      });
    };
    globalThis.endCapsuleRate=()=>{globalThis.fetch=original;delete globalThis.releaseCapsuleRate;delete globalThis.endCapsuleRate;};
  });
  async function write(text){
    const opened=app.waitForEvent('window',{timeout:5000});
    await rail.locator('#ask').click();
    const popup=await opened;
    await popup.locator('#request').fill(text);
    await popup.locator('#request').press('Control+Enter').catch(e=>{if(!popup.isClosed())throw e;});
    return popup;
  }
  async function closedAfterSend(popup) {
    if(!popup.isClosed()) await popup.waitForEvent('close',{timeout:3000});
  }
  try {
    // Exercise the summoned shell with real Enter. Its fetch remains pending until explicitly released.
    await page.evaluate(()=>window.orvlet.capsuleAction('dismiss'));
    await rail.locator('#ask').click();
    await page.waitForFunction(()=>document.body.dataset.shell==='compose');
    await page.locator('#request').fill('Convert 119 CHF to SGD');
    await page.locator('#request').press('Enter');
    await page.waitForFunction(()=>document.body.dataset.shell==='closed' && document.querySelector('#pending [data-status="running"]'));
    await app.evaluate(()=>new Promise((resolve,reject)=>{
      const deadline=Date.now()+3000;
      function check(){
        if(typeof globalThis.releaseCapsuleRate==='function')return resolve();
        if(Date.now()>=deadline)return reject(Error('The delayed source did not start.'));
        setTimeout(check,20);
      }
      check();
    }));
    await rail.locator('#ask').click();
    assert.equal(await page.locator('#request').inputValue(),'');
    await page.locator('#request').fill('Second draft');
    await app.evaluate(()=>globalThis.releaseCapsuleRate());
    await page.waitForFunction(()=>!document.querySelector('#pending li'));
    assert.equal(await page.locator('#request').inputValue(),'Second draft');
    assert.equal(await page.evaluate(()=>document.body.dataset.shell),'compose');
    await page.locator('#request').fill('');
    await page.evaluate(()=>window.orvlet.capsuleAction('shelf'));
    await page.waitForFunction(()=>document.body.dataset.shell==='shelf');
    const slow=await write('Convert 123 CHF to SGD');
    await closedAfterSend(slow);
    await page.locator('#pending li').waitFor();
    const quick=await write('Note: independent fixture');
    await page.waitForFunction(()=>[...document.querySelectorAll('#tasks .task-name')].some(el=>el.textContent.includes('independent fixture')));
    assert.equal(await page.locator('#pending li').count(),1);
    if(!quick.isClosed())await quick.waitForEvent('close',{timeout:5000});
    await app.evaluate(()=>globalThis.releaseCapsuleRate());
    await page.waitForFunction(()=>!document.querySelector('#pending li'));
    assert.ok((await page.evaluate(()=>window.orvlet.load())).some(t=>t.from==='CHF'&&t.to==='SGD'&&t.amount===123));
    const stopped=await write('Convert 321 CHF to SGD');
    await page.locator('#pending li').waitFor();
    await closedAfterSend(stopped);
    await page.getByRole('button',{name:'Stop',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('#pending li'));
    assert.ok(!(await page.evaluate(()=>window.orvlet.load())).some(t=>t.from==='CHF'&&t.to==='SGD'&&t.amount===321));
    await app.evaluate(()=>{
      const current=globalThis.fetch;
      globalThis.fetch=(url,init)=>String(url).endsWith('/v2/rate/CHF/SGD')?Promise.resolve(new Response('',{status:503})):current(url,init);
    });
    const failing=await write('Convert 323 CHF to SGD');
    await closedAfterSend(failing);
    const failed=page.locator('#pending [data-status="failed"]');
    await failed.getByRole('button',{name:'Edit request'}).waitFor();
    const retry=app.waitForEvent('window');
    await failed.getByRole('button',{name:'Edit request'}).click();
    const retryWindow=await retry;
    assert.equal(await retryWindow.locator('#request').inputValue(),'Convert 323 CHF to SGD');
    await retryWindow.locator('#request').fill('');
    await retryWindow.keyboard.down('Escape').catch(e=>{if(!retryWindow.isClosed())throw e;});
    await closedAfterSend(retryWindow);

  } finally {await app.evaluate(()=>globalThis.endCapsuleRate());}
  const note=(await page.evaluate(()=>window.orvlet.load())).find(t=>t.kind==='note' && t.title.includes('independent fixture'));
  const configuration=await page.evaluate(()=>window.orvlet.settings());
  if(!configuration.endpoint)await page.evaluate(()=>window.orvlet.saveSettings({endpoint:'http://127.0.0.1:1/v1/chat/completions',model:'fixture',key:'',protocol:'chat'}));
  await app.evaluate(()=>{
    const original=globalThis.fetch,calls=[];
    let entered;
    globalThis.steeringEntered=new Promise(resolve=>entered=resolve);
    globalThis.fetch=async(url,init)=>{
      if(!String(init?.body).includes('capsule steering fixture')) return original(url,init);
      const prompt=JSON.parse(JSON.parse(init.body).messages.at(-1).content).request;
      calls.push(prompt);
      if(calls.length===1) {
        entered();
        await new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));
      }
      return Response.json({choices:[{message:{content:JSON.stringify({kind:'note',title:'Merged fixture',text:prompt})}}]});
    };
    globalThis.endSteeringFixture=()=>{globalThis.fetch=original;delete globalThis.steeringEntered;delete globalThis.endSteeringFixture;return calls;};
  });
  try{
    const opened=app.waitForEvent('window');
    await page.evaluate(id=>window.orvlet.capsuleAction('compose',id),note.id);
    const editor=await opened;
    await editor.locator('#request').fill('Prepare the capsule steering fixture');
    await editor.locator('#request').press('Enter').catch(e=>{if(!editor.isClosed())throw e;});
    await app.evaluate(()=>Promise.race([globalThis.steeringEntered,new Promise((_,reject)=>setTimeout(()=>reject(Error('Model request did not start')),4000))]));
    await closedAfterSend(editor);
    const adjusted=app.waitForEvent('window');
    await page.getByRole('button',{name:'Add instruction'}).click();
    const correction=await adjusted;
    await correction.locator('#request').fill('Include the corrected heading');
    await correction.locator('#request').press('Enter').catch(e=>{if(!correction.isClosed())throw e;});
    await page.waitForFunction(()=>[...document.querySelectorAll('.task-name')].some(n=>n.textContent==='Merged fixture'));
    const saved=(await page.evaluate(()=>window.orvlet.load())).find(t=>t.id===note.id);
    assert.equal(saved.text,'Prepare the capsule steering fixture\n\nInclude the corrected heading');
  } finally {
    const calls=await app.evaluate(()=>globalThis.endSteeringFixture());
    if(!configuration.endpoint)await page.evaluate(()=>window.orvlet.saveSettings({endpoint:'',model:'',key:''}));
    assert.equal(calls.length,2);
  }
  for(const prompt of ['Set a timer for 9 minutes called Group Alpha','Set a timer for 11 minutes called Group Beta']){
    const command=await write(prompt);
    await closedAfterSend(command);
    await page.waitForFunction(()=>!document.querySelector('#pending li'));
  }
  const timerTool=page.locator('#tasks .timer-entry:visible');
  assert.equal(await timerTool.count(),1);
  await timerTool.locator('.row-open').click();
  const detail=page.locator('#tasks .task[data-capsule-detail]');
  await detail.locator('summary').filter({hasText:/^Timers \(/}).click();
  await detail.getByRole('button',{name:/Group Beta/}).click();
  const beta=await detail.getAttribute('data-id');
  assert.equal((await page.evaluate(()=>window.orvlet.load())).find(t=>t.id===beta)?.title,'Group Beta');
  await detail.getByRole('button',{name:'Add a minute'}).click();
  assert.equal((await page.evaluate(()=>window.orvlet.load())).find(t=>t.id===beta)?.durationMs,720000);
  await page.evaluate(()=>window.orvlet.capsuleAction('shelf'));
  await page.locator('#add').click();
  await page.locator('#add-timer').click();
  await page.waitForFunction(()=>document.body.dataset.shell==='detail' && document.querySelector('.task[data-capsule-detail] input[name="minutes"]'));
  await page.evaluate(()=>window.orvlet.capsuleAction('shelf'));
  const windowsBefore=app.windows().length;
  await page.locator('[data-id="'+note.id+'"] .row-open').dblclick();
  await page.waitForFunction(id=>document.body.dataset.shell==='detail' && document.querySelector('[data-capsule-detail]')?.dataset.id===id,note.id);
  assert.ok(await page.getByRole('button',{name:'Original request',exact:true}).isVisible());
  assert.equal(app.windows().length,windowsBefore,'A note opens its card; the original request is a separate action.');
  await page.evaluate(()=>window.orvlet.capsuleAction('shelf'));
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(w=>w.isVisible())),false);
  return 'Compact strip, task shelf, selected card, pin, summon, Escape, draft continuity, background work, per-command Stop, forced-new routing, live instruction merging and grouped timer editing';
}
