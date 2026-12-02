import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import fs from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';

// Reopen a dormant source over a delayed HTTP connection, then switch to the
// already-open page before the response arrives.
async function switchWhileLoading({app,shell,row,panel,profile,id}) {
  const started=Promise.withResolvers(), release=Promise.withResolvers();
  let delay=false;
  const server=http.createServer(async (request,response)=>{
    if (request.url!=='/notes') {response.writeHead(404).end();return;}
    if (delay) {started.resolve();await release.promise;}
    response.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'}).end('<title>Meeting notes</title>Meeting notes');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const notes='http://127.0.0.1:'+server.address().port+'/notes';
    const opened=app.waitForEvent('window',{timeout:8000});
    await shell.keyboard.press('Control+l');
    await shell.locator('#web-address').fill(notes);
    await shell.locator('#web-address').press('Enter');
    const second=await opened;
    await second.waitForFunction(url=>document.getElementById('address')?.value===url,notes);
    await second.getByRole('button',{name:'Tasks',exact:true}).click();
    const secondId=await shell.evaluate(async url=>(await window.orvlet.load()).find(task=>task.url===url).id,notes);
    const closed=second.waitForEvent('close',{timeout:8000});
    await app.evaluate(async (_,url)=>{
      const pipe=globalThis.panelCheckTarget.pipe;
      const {targetInfos}=await pipe.send('Target.getTargets');
      const {targetId}=targetInfos.find(target=>target.type==='page' && target.url===url);
      await pipe.send('Target.closeTarget',{targetId});
    },notes);
    await closed;
    delay=true;
    const slow=shell.evaluate(id=>window.orvlet.openSource({id}),secondId);
    try {
      await Promise.race([started.promise,pause(8000,undefined,{ref:false}).then(()=>{throw Error('No HTTP request for dormant source');})]);
      await row.dblclick();
      const lastSource=path.join(profile,'last-source.json');
      const deadline=Date.now()+8000;
      while (JSON.parse(fs.readFileSync(lastSource)).id!==id) {
        if (Date.now()>deadline) throw Error('Switch did not present the original card’s source');
        await pause(25);
      }
    } finally {
      release.resolve();
      await slow;
    }
    await panel.getByRole('button',{name:'Show card',exact:true}).click();
    await shell.waitForFunction(id=>document.body.dataset.shell==='detail' && document.querySelector('[data-capsule-detail]')?.dataset.id===id,id);
    await shell.locator('.task[data-capsule-detail]').getByRole('button',{name:'Open source',exact:true}).click();
    await panel.getByRole('button',{name:'Tasks',exact:true}).click();
    await shell.waitForFunction(()=>document.body.dataset.shell==='shelf');
  } finally {
    release.resolve();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
}

export async function checkPanel({app, shell, row, url, report, profile}) {
  // Capture the actual target used by the task through the existing private pipe.
  await app.evaluate(({app}, profile) => {
    if (app.getPath('userData') !== profile) throw Error('Expected the temporary test profile.');
    const require = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/main.cjs');
    const proto = require('./native-page.cjs').NativePage.prototype;
    const original = proto.send;
    proto.send = function(...args) {
      proto.send = original;
      globalThis.panelCheckTarget = this;
      return original.apply(this, args);
    };
  }, profile);
  const opened = app.waitForEvent('window', { predicate: async p => {
    await p.waitForURL('**/source/panel.html', {timeout:8000});
    return true;
  }, timeout:15000 });
  await row.dblclick();
  const panel = await opened;
  panel.setDefaultTimeout(8000);
  const waitAddress = expected => panel.waitForFunction(value =>
    document.getElementById('address').value === value, expected, {timeout:8000});
  await waitAddress(url);
  const targetInfo = () => app.evaluate(async () => {
    const target = globalThis.panelCheckTarget;
    const { result } = await target.send('Runtime.evaluate', {
      expression: '({url:location.href,detailsOpen:!document.querySelector("dl")?.hidden,heading:document.querySelector("dt")?.textContent})',
      returnByValue:true,
    });
    return { id:target.targetId, ...result.value };
  });
  const first = await targetInfo();
  assert.equal(first.url,url);
  assert.equal(first.heading,'Doors open');
  assert.equal(first.detailsOpen,true,'Double-click must keep the actual page the agent already interacted with.');
  const newer = url + '?edition=2';
  const address = panel.getByRole('textbox',{name:'Web address'});
  await address.fill(newer);
  await address.press('Enter');
  await panel.getByRole('button',{name:'Back',exact:true}).waitFor();
  await panel.waitForFunction(()=>!document.getElementById('back').disabled);
  assert.equal((await targetInfo()).url,newer);
  await panel.getByRole('button',{name:'Back',exact:true}).click();
  await waitAddress(url);
  await panel.getByRole('button',{name:'Forward',exact:true}).click();
  await waitAddress(newer);
  await panel.getByRole('button',{name:'Reload'}).click();
  await panel.keyboard.press('Control+l');
  await panel.waitForFunction(()=>document.activeElement===document.getElementById('address'));
  await address.fill('file:///unavailable');
  await address.press('Enter');
  await panel.waitForFunction(()=>!document.getElementById('address').checkValidity());
  assert.equal((await targetInfo()).url,newer);
  await address.press('Escape');
  const win = await app.browserWindow(panel);
  await win.evaluate(w=>w.setContentSize(320,320));
  await panel.waitForFunction(()=>innerWidth===320);
  assert.deepEqual(await panel.locator('form').evaluate(f=>[f.getBoundingClientRect().height,f.getBoundingClientRect().bottom,f.scrollWidth]),[22,52,320]);
  await panel.screenshot({path:path.join(report,'source-toolbar-320.png'),clip:{x:0,y:0,width:320,height:52}});
  await panel.getByRole('button',{name:'Show card',exact:true}).click();
  await shell.waitForFunction(()=>document.body.dataset.shell==='detail');
  const id=await shell.locator('.task[data-capsule-detail]').getAttribute('data-id');
  assert.equal(await row.locator('xpath=ancestor::li').getAttribute('data-id'),id);
  await shell.locator('#home-title').dblclick();
  await panel.getByRole('button',{name:'Tasks',exact:true}).click();
  await shell.waitForFunction(()=>document.body.dataset.shell==='shelf');
  await row.dblclick();
  for (let roundTrip=0; roundTrip<4; roundTrip++) {
    await panel.getByRole('button',{name:'Back',exact:true}).click();
    await waitAddress(url);
    await panel.keyboard.press('Alt+ArrowRight');
    await waitAddress(newer);
  }
  assert.equal((await targetInfo()).id,first.id);
  const panelCount=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().filter(w=>w.webContents.getURL().endsWith('/source/panel.html')).length);
  assert.equal(panelCount,1);
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(w=>w.isVisible())),false);
  await panel.getByRole('button',{name:'Tasks',exact:true}).click();
  await shell.waitForFunction(()=>document.body.dataset.shell==='shelf');
  await switchWhileLoading({app,shell,row,panel,profile,id});
  await app.evaluate(()=>{delete globalThis.panelCheckTarget;});
  return 'Double-click the live Chromium page, navigate, return to its card or task list, and switch between sources while one is still loading';
}
