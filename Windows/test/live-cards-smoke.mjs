import assert from 'node:assert/strict';
import path from 'node:path';

// The public API is isolated behind the two Node builtins used by the packaged
// reader; the request, IPC, saved readings, renderer and controls stay real.
export async function checkLiveCards({app,page,submit,saved,taskRow,report}) {
  await app.evaluate(({app})=>{
    const req=process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/main.cjs');
    const dns=req('node:dns/promises'), https=req('node:https'), {Readable}=req('node:stream');
    const {EventEmitter}=req('node:events'), {syncBuiltinESMExports}=req('node:module');
    const oldGet=https.get,oldLookup=dns.lookup;
    dns.lookup=function(host,...args){
      if(host==='wttr.in') return Promise.resolve([{family:4,address:'1.1.1.1'}]);
      return oldLookup.call(this,host,...args);
    };
    https.get=function(url,options,cb){
      if(new URL(url).hostname!=='wttr.in') return oldGet.call(this,url,options,cb);
      const body={current_condition:[{temp_C:'22',temp_F:'72'}],weather:Array.from({length:3},(_,i)=>({
        date:'2026-12-0'+(i+1),maxtempC:'25',mintempC:'18',maxtempF:'77',mintempF:'64'}))};
      const stream=Readable.from([Buffer.from(JSON.stringify(body))]);
      stream.statusCode=200;
      queueMicrotask(()=>cb(stream));
      return new EventEmitter();
    };
    syncBuiltinESMExports();
    globalThis.endWeatherFixture=()=>{https.get=oldGet;dns.lookup=oldLookup;syncBuiltinESMExports();};
  });
  try {
    await submit('Weather in Hong Kong tomorrow',20000);
    let weather=(await saved()).find(t=>t.kind==='weather');
    assert.equal(weather.city,'Hong Kong');
    const row=taskRow(weather.id);
    await row.locator('.row-open').click();
    await row.getByLabel('Temperature unit').selectOption('F');
    await row.getByRole('button',{name:'Save changes'}).click();
    await page.waitForFunction(id=>document.querySelector('[data-id="'+id+'"] .task-value')?.textContent==='77 °F',weather.id);
    weather=(await saved()).find(t=>t.id===weather.id);
    assert.equal(weather.unit,'F');
    await row.locator('.row-open').click();
    await row.getByRole('button',{name:'Refresh',exact:true}).click();
    await row.getByText('64 °F',{exact:true}).waitFor();
    await page.screenshot({path:path.join(report,'weather-card.png')});
    await row.locator('.row-open').click();
    await submit('Set a 25-minute tea timer');
    const tea=(await saved()).find(t=>t.kind==='timer' && t.prompt==='Set a 25-minute tea timer');
    const timer=taskRow(tea.id);
    if(await timer.locator('.row-open').isVisible()) await timer.locator('.row-open').click();
    else {
      await page.locator('#tasks .timer-entry:visible .row-open').click();
      const tool=page.locator('#tasks .task[data-capsule-detail]');
      await tool.locator('summary').filter({hasText:/^Timers \(/}).click();
      await tool.getByRole('button',{name:new RegExp(tea.title)}).click();
    }
    await timer.getByRole('button',{name:'Add a minute'}).click();
    assert.equal((await saved()).find(t=>t.id===tea.id).durationMs,1560000);
    await timer.getByRole('button',{name:'Stop timer'}).click();
    await timer.locator('summary').filter({hasText:'History'}).click();
    await timer.getByText(/Stopped/).first().waitFor();
    await page.screenshot({path:path.join(report,'timer-history.png')});
    await timer.getByRole('button',{name:'Restart',exact:true}).click();
    assert.ok((await saved()).find(t=>t.id===tea.id).deadline>Date.now());
    if(await timer.locator('.row-open').isVisible())await timer.locator('.row-open').click();
    else await page.evaluate(()=>window.orvlet.capsuleAction('shelf'));
    return 'Create a weather card, save Fahrenheit, refresh its forecast, extend a timer, stop it, inspect its history and restart it';
  } finally { await app.evaluate(()=>{globalThis.endWeatherFixture();delete globalThis.endWeatherFixture;}); }
}
