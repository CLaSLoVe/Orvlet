import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { _electron } from 'playwright-core';
import { archiveBeforeRestart, checkArchiveAfterRestart } from './archive-check.mjs';

const [executablePath, profile, report, ...appArgs] = process.argv.slice(2);
const flags = ['--orvlet-background-check', '--user-data-dir=' + profile, '--disable-gpu', '--mute-audio'];
await fs.mkdir(profile, { recursive: true });
const checks = [];
let app;
let page;
async function launch() {
  app = await _electron.launch({ executablePath, args: [...flags, ...appArgs], timeout: 30000 });
  await app.firstWindow();
  const startup=Date.now()+12000;
  while (!(page=app.windows().find(p=>p.url().endsWith('/ui/index.html')))) {
    if (Date.now()>=startup) throw Error('Orvlet task window did not load.');
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  page.setDefaultTimeout(5000);
  await page.locator('#request, .task-name').first().waitFor({ state: 'attached' });
  try { await page.waitForFunction(() => !document.querySelector('#composer').hidden || document.querySelector('.task-name')); }
  catch(error) { throw Error('Task UI failed to initialize: '+await page.locator('#error').textContent(),{cause:error}); }
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible())), false);
}
async function commandPage() {
  const until=Date.now()+4000;
  do {
    for(const p of app.windows()) {
      if(p.isClosed())continue;
      if(await p.locator('#request').isVisible().catch(()=>false))return p;
    }
    await new Promise(resolve=>setTimeout(resolve,30));
  } while(Date.now()<until);
  throw Error('The command field did not open.');
}
async function submit(text, timeout=5000) {
  const open=await Promise.all(app.windows().map(p=>p.locator('#request').isVisible().catch(()=>false)));
  if(!open.some(Boolean)){await page.locator('#add').click();if(await page.locator('#add-command').isVisible())await page.locator('#add-command').click();}
  const command=await commandPage();
  await command.locator('#request').fill(text);
  const field=command.locator('#request');
  await field.press('Enter').catch(error=>{if(!command.isClosed()) throw error;});
  if(!command.isClosed()) await command.locator('#composer').waitFor({state:'hidden',timeout}).catch(error=>{
    if(!command.isClosed())throw error;
  });
  await page.waitForFunction(()=>!document.querySelector('#pending [data-status="running"]'),null,{timeout});
  const failed=page.locator('#pending [data-status="failed"]');
  if(await failed.count()) throw Error('Command did not finish: '+await failed.last().innerText());
}
const rows = () => page.locator('#tasks > li');
const titles = () => page.locator('.task-name').allTextContents();
async function screenshot(name) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await window.orvlet.fitHeight(Math.ceil(document.querySelector('main').getBoundingClientRect().height));
  });
  const height = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/ui/index.html')).getContentBounds().height);
  await page.waitForFunction(expected => Math.abs(innerHeight - expected) <= 1, height);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: path.join(report, name + '.png') });
}
async function saved() { return page.evaluate(() => window.orvlet.load()); }
const taskRow = id => page.locator('#tasks > li[data-id="' + id + '"]');
async function openConversation(id) {
  await taskRow(id).locator('.row-open').press('Shift+F10');
  await page.locator('#continue').click();
}
async function continueTask(id, prompt) {
  await openConversation(id);
  await submit(prompt);
}

const calculator = { kind: 'calculator', title: 'Reading time',
  inputs: [{ id: 'pages', label: 'Pages', value: 60 }, { id: 'speed', label: 'Pages per hour', value: 20 }],
  results: [{ label: 'Time needed', unit: 'hours', tokens: ['pages', 'speed', '/'] }] };
let calculatorRequests = 0;
let browserPlans = 0;
const memoryObservations = [];
const fixture = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url.split('?')[0] === '/bulletin') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<main><button onclick="document.querySelector(\'dl\').hidden=false">Show details</button>' +
        '<dl hidden><dt>Doors open</dt><dd>14:45 at Studio 3</dd></dl></main>');
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(body.model, 'fixture');
    if (process.platform === 'win32') assert.equal(req.headers.authorization, 'Bearer desktop-fixture-only');
    const prompt = body.messages.at(-1).content;
    let result;
    if (prompt.includes('Adjustable stitch counter')) {
      result={kind:'workspace',title:'Stitch counter',fields:[{key:'step',label:'Increment',type:'number'}],
        outputs:[{key:'stitches',label:'Stitches',type:'value'}],actions:[{key:'add',label:'Add stitches',code:'return {stitches:state.stitches+input.step}'}],
        state:{step:2,stitches:0},compactKey:'stitches'};
    } else if (prompt==='Connection test') result={connected:true};
    else if (prompt.includes('Write fixture-result.json from this attachment')) {
      assert.ok(!prompt.includes('local-only-document-marker'));
      result={kind:'document',filename:'fixture-result.json',code:'return {content:JSON.stringify(Object.values(input.files))};'};
    } else if (prompt.includes('Which finish did I choose?')) {
      const remembered = JSON.stringify(JSON.parse(prompt).memory || {}).toLowerCase().includes('satin finish');
      memoryObservations.push(remembered);
      result = { kind: 'reply', text: remembered ? 'You chose a satin finish.' : 'No finish preference is saved.' };
    } else if (body.messages[0].content.startsWith('Plan the person')) {
      assert.ok(!prompt.includes('Studio 3'));
      browserPlans++;
      result = { steps: [{ op: 'click', role: 'button', label: 'Show details' }, { op: 'read', role: 'text', label: 'Doors open', near: true }],
        actions:[{op:'click',role:'button',label:'Show details'}],
        markup:{html:'<section><small data-bind="label1"></small><strong class="doors" data-bind="reading1"></strong><button data-action="action1"></button></section>',
          css:'.doors{font-size:24px;color:var(--accent)}'} };
    } else if (prompt.includes('Build an adjustable reading time calculator')) {
      calculatorRequests++;
      result = calculator;
    } else {
      res.writeHead(422).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }));
  } catch {
    res.writeHead(400).end();
  }
});
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
try {
  await launch();
  await screenshot('compose');
  await page.getByRole('button', { name: 'Set a 25-minute timer' }).click();
  await rows().first().locator('.transport').click();
  await submit('Set a timer for 25 minutes');
  await rows().first().locator('.transport').click();
  const [a, b] = await titles();
  assert.notEqual(a, b);
  // Both title strings fit the real compact row even when their values coincide.
  assert.ok(await page.locator('.task-name').evaluateAll(names => names.every(n => n.scrollHeight <= n.clientHeight + 1)));
  checks.push('Create, pause and distinguish two timers');

  await submit('360 港币，四个人平摊。');
  const bill = page.locator('.task').filter({ hasText: 'Shared bill' });
  assert.match(await bill.locator('.task-value').innerText(), /90/);
  await bill.locator('.row-open').click();
  await bill.locator('input[name=people]').fill('3');
  await bill.getByRole('button', { name: 'Save changes' }).click();
  assert.match(await bill.locator('.task-value').innerText(), /120/);
  // Exercise the actual preference so the shelf and detached windows use the same colors.
  for(const appearance of ['light','dark']) {
    await page.locator('#settings-open').click();
    await page.getByRole('tab',{name:'Appearance'}).click();
    const scheme = page.getByRole('radiogroup',{name:'Appearance',exact:true});
    await scheme.getByRole('radio',{name:appearance==='light'?'Light':'Dark',exact:true}).check();
    await page.waitForFunction(value=>document.documentElement.style.colorScheme===value,appearance);
    if (appearance==='light') {
      await page.getByRole('tab',{name:'General'}).click();
      await screenshot('settings-general');
    }
    await page.locator('#settings-back').click();
    await page.locator('#settings').waitFor({state:'hidden'});
    await screenshot('cards-'+appearance);
  }
  checks.push('Split a bill and persist the edited headcount; light and dark appearance');

  await page.locator('#settings-open').click();
  await page.getByRole('tab',{name:'Models'}).click();
  await page.getByLabel('Provider',{exact:true}).selectOption('custom');
  await page.getByLabel('API endpoint').fill('http://127.0.0.1:' + fixture.address().port + '/v1');
  await page.getByLabel('Model ID').fill('fixture');
  if (process.platform === 'win32') await page.getByLabel('API key', { exact: true }).fill('desktop-fixture-only');
  const quickRoute = page.locator('#model-form [name=decisionsEnabled]');
  await page.locator('#model-form summary').filter({hasText:'GPT Decisions'}).click();
  assert.ok(await quickRoute.isChecked());
  await quickRoute.uncheck();
  await page.locator('#model-form').getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Saved',{exact:true}).waitFor();
  await page.locator('#settings-back').click();
  await page.locator('#settings').waitFor({ state: 'hidden' });
  await page.locator('#settings-open').click();
  await page.getByRole('tab',{name:'Models'}).click();
  assert.equal(await quickRoute.isChecked(), false);
  await quickRoute.check();
  await screenshot('settings-fast-route');
  await page.locator('#model-form').getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Saved',{exact:true}).waitFor();
  await page.locator('#settings-back').click();
  await page.locator('#settings').waitFor({ state: 'hidden' });
  assert.equal((await page.evaluate(() => window.orvlet.settings())).decisionsEnabled, true);
  checks.push('Persist and re-enable the GPT Decisions fast route in Settings');
  if (process.platform === 'win32') {
    const settings = await page.evaluate(() => window.orvlet.settings());
    assert.equal(settings.hasKey, true);
    assert.ok(!(await fs.readFile(path.join(profile, 'model.json'), 'utf8')).includes('desktop-fixture-only'));
  }
  await submit('Build an adjustable reading time calculator for 60 pages at 20 pages per hour');
  const generated = page.locator('.task').filter({ hasText: 'Reading time' });
  await generated.locator('.row-open').click();
  assert.match(await generated.locator('output').innerText(), /3 hours/);
  await generated.locator('[name=number-0]').fill('80');
  assert.match(await generated.locator('output').innerText(), /4 hours/);
  await screenshot('calculator');
  await generated.getByRole('button', { name: 'Save changes' }).click();
  assert.match(await generated.locator('.task-value').innerText(), /4 hours/);
  assert.equal(calculatorRequests, 1);
  checks.push('Generate a calculator through configured model endpoint and edit it offline');

  await app.evaluate(() => {
    const fetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (url, options) => {
      if (!String(url).startsWith('https://api.frankfurter.dev/')) return fetch(url, options);
      calls++;
      const [base, quote] = String(url).split('/').slice(-2);
      if (calls === 2) return Promise.resolve(new Response('Unavailable', { status: 503 }));
      return Promise.resolve(Response.json({ base, quote, rate: base === 'USD' ? 7.8 : 0.128,
        date: new Date().toISOString().slice(0, 10) }));
    };
  });
  await submit('把100美元换成港币');
  const currency = rows().first();
  assert.match(await currency.locator('.task-value').innerText(), /780.00 HKD/);
  await currency.locator('.row-open').click();
  await currency.getByLabel('Amount', { exact: true }).fill('20');
  assert.match(await currency.locator('output').innerText(), /156.00 HKD/);
  await currency.getByRole('button', { name: 'Refresh' }).click();
  await currency.getByText(/Refresh failed/).waitFor();
  assert.match(await currency.locator('output').innerText(), /156.00 HKD/);
  await currency.getByRole('button', { name: 'Swap currencies' }).click();
  await currency.getByRole('button', { name: 'Save changes' }).click();
  await currency.locator('.detail').waitFor({ state: 'hidden' });
  assert.match(await currency.locator('.task-value').innerText(), /2.56 USD/);
  checks.push('Recalculate a dated exchange rate, keep it after an outage, swap currencies');

  const billId = (await saved()).find(t => t.kind === 'bill').id;
  await continueTask(billId, 'Remember to use a satin finish.');
  await page.locator('#outcome').filter({ hasText: 'Saved in this task.' }).waitFor();
  const archivedNote = await archiveBeforeRestart(page, submit, continueTask);
  const before = await titles();
  const dropRow = rows().nth(1).locator('.task-row');
  const dropBounds = await dropRow.boundingBox();
  await rows().first().locator('.task-row').dragTo(dropRow, {targetPosition: {x: 60, y: Math.floor(dropBounds.height * .75)}});
  const order = await titles();
  assert.deepEqual(order, [before[1], before[0], ...before.slice(2)]);
  await page.waitForFunction(async expected => (await window.orvlet.load()).map(t => t.title).join() === expected, order.join());
  await app.close();
  app = null;
  await launch();
  assert.deepEqual(await titles(), order);
  await checkArchiveAfterRestart(page, archivedNote, submit, screenshot);
  checks.push('Archive a task, restore its original card and conversation after restart, then recover it by a Chinese request');
  assert.match(await page.locator('.task').filter({ hasText: 'Reading time' }).locator('.task-value').innerText(), /4 hours/);
  assert.equal((await saved()).filter(t => t.kind === 'timer' && t.deadline === null).length, 2);
  const pausedTimer=page.locator('.timer-entry:visible').getByRole('button',{name:/^Resume /}).first();
  const resumeLabel=await pausedTimer.getAttribute('aria-label');
  await pausedTimer.click();
  await page.getByRole('button',{name:resumeLabel.replace(/^Resume /,'Pause '),exact:true}).waitFor();
  await rows().first().locator('.row-open').press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Remove task' }).click();
  assert.equal(await rows().count(), order.length - 1);
  checks.push('Drag to reorder, restart, resume and remove a task');

  const running = (await saved()).find(t => t.kind === 'timer' && t.deadline !== null);
  await app.evaluate(({ app, safeStorage }, { profile, title, archivedTitle }) => {
    if (app.getPath('userData') !== profile) throw Error('Use the temporary desktop profile.');
    const fs = process.getBuiltinModule('node:fs');
    const file = process.getBuiltinModule('node:path').join(profile, 'model.json');
    const original = fs.readFileSync(file);
    const encrypted = Buffer.from('synthetic-test-ciphertext');
    const decrypt = safeStorage.decryptStringAsync;
    const fetch = globalThis.fetch;
    const result = { decisions: 0, otherRequests: 0 };
    safeStorage.decryptStringAsync = async value => {
      if (!Buffer.from(value).equals(encrypted)) throw Error('Unexpected fixture credential.');
      return { result: 'isolated-router-key' };
    };
    globalThis.fetch = async (url, init) => {
      if (String(url) !== 'https://api.openai.com/v1/decisions') {
        result.otherRequests++;
        throw Error('No external requests in the router fixture.');
      }
      if (init.headers.Authorization !== 'Bearer isolated-router-key') throw Error('Wrong routing credential.');
      result.decisions++;
      const { input, questions } = JSON.parse(init.body);
      const { request, candidates } = input[0].content[0].data;
      const archived = request.includes('archived');
      if (candidates.some(c => (c.availability === 'archived') !== archived)) throw Error('Unexpected archive disclosure.');
      const target = candidates.find(c => c.title === (archived ? archivedTitle : title));
      const choices = { route: target.ref, family: 'local', action: archived ? 'none' : 'pause' };
      return Response.json({ answers: questions.map(q => ({ name: q.name, type: 'choice', choice: choices[q.name],
        confidence: 1, probabilities: q.choices.map(({ value }) => ({ value, probability: Number(value === choices[q.name]) })) })) });
    };
    globalThis.restoreRouterFixture = () => {
      fs.writeFileSync(file, original);
      safeStorage.decryptStringAsync = decrypt;
      globalThis.fetch = fetch;
      delete globalThis.restoreRouterFixture;
      return result;
    };
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(original), decisionKey: encrypted.toString('base64') }));
  }, { profile, title: running.title, archivedTitle: archivedNote.title });
  try {
    const count = await rows().count();
    await submit('Put my ticking countdown on hold for now.');
    assert.equal((await saved()).find(t => t.id === running.id).deadline, null);
    assert.equal(await rows().count(), count);
    await submit('Bring back the archived note about pottery.');
    assert.deepEqual((await saved()).find(t => t.id === archivedNote.id),archivedNote);
    assert.equal(await rows().count(), count + 1);
  } finally {
    const requests = await app.evaluate(() => globalThis.restoreRouterFixture());
    assert.deepEqual(requests, { decisions: 2, otherRequests: 0 });
  }
  checks.push('Route an Add request to pause the running timer in one GPT Decisions request');
  checks.push('Route an explicit archive description through GPT Decisions and restore one card without rerunning it');

  await openConversation(billId);
  await (await commandPage()).locator('#conversation > summary').click();
  await (await commandPage()).locator('#task-history').getByText('Remember to use a satin finish.', { exact: true }).waitFor();
  await (await commandPage()).screenshot({path:path.join(report,'task-history.png')});
  await submit('Which finish did I choose?');
  await page.locator('#outcome').filter({ hasText: 'You chose a satin finish.' }).waitFor();
  await continueTask(billId, 'Forget satin finish');
  await page.locator('#outcome').filter({ hasText: /forgotten/ }).waitFor();
  await continueTask(billId, 'Which finish did I choose?');
  await page.locator('#outcome').filter({ hasText: 'No finish preference is saved.' }).waitFor();
  assert.deepEqual(memoryObservations, [true, false]);
  await page.locator('#settings-open').click();
  await page.getByRole('tab',{name:'Data'}).click();
  await page.locator('#memory-settings > summary').click();
  await page.locator('#memory-settings').getByText('Conversations', { exact: true }).waitFor();
  await screenshot('settings-memory');
  await page.getByRole('tab',{name:'Access'}).click();
  await page.locator('#calendar-settings details > summary').click();
  await page.locator('#calendar-settings [name=calendarClientId]').waitFor();
  await page.locator('#settings-back').click();
  checks.push('Remember a scoped instruction, recall it after restart, forget it and recheck the next model request');

  const url = 'http://127.0.0.1:' + fixture.address().port + '/bulletin';
  await submit('On ' + url + ' click Show details and read Doors open.',30000);
  const browser = (await saved()).find(t => t.kind === 'browser');
  assert.equal(browser.receipt.status, 'done', browser.receipt.text);
  assert.equal(browser.receipt.sourceURL, url);
  assert.equal(browser.receipt.text, '14:45 at Studio 3');
  assert.equal(browser.title, 'Doors open');
  assert.equal(await taskRow(browser.id).locator('.task-name').innerText(), 'Doors open');
  assert.equal(browserPlans, 1);
  await taskRow(browser.id).locator('.row-open').click();
  const opening=taskRow(browser.id).locator('.bound-web-surface .doors');
  await opening.filter({ hasText: '14:45 at Studio 3' }).waitFor();
  assert.equal(await opening.evaluate(el=>getComputedStyle(el).fontSize),'24px');
  assert.equal(await taskRow(browser.id).getByRole('button',{name:'Show details',exact:true}).count(),1);
  await screenshot('browser-reading');
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible())), false);
  checks.push('Add a browser task, click a real source control, and read the result from its card');

  const { checkPanel } = await import(pathToFileURL(path.resolve('Windows/test/panel-smoke.mjs')).href);
  checks.push(await checkPanel({app, shell:page, row:taskRow(browser.id).locator('.row-open'), url, report, profile}));

  const eventRequest = 'Orvlet calendar: 2027-02-15 14:00-15:00 Studio review';
  await submit(eventRequest);
  const firstEvent = (await saved()).find(t => t.kind === 'calendar');
  assert.equal(firstEvent.receipt.status, 'created');
  assert.equal(firstEvent.receipt.provider, 'local');
  await submit(eventRequest);
  const duplicate = (await saved()).find(t => t.kind === 'calendar' && t.receipt.status === 'exists');
  assert.equal(duplicate.id, firstEvent.id);
  assert.equal(duplicate.receipt.uid, firstEvent.receipt.uid);
  const eventRow = taskRow(duplicate.id);
  await screenshot('browser-calendar-list');
  await eventRow.locator('.row-open').click();
  await screenshot('calendar-detail');
  await eventRow.locator('[name=eventStart]').fill('2027-02-15T15:30');
  await eventRow.locator('[name=eventEnd]').fill('2027-02-15T16:30');
  await eventRow.getByText('Event details', { exact: true }).click();
  await eventRow.locator('[name=eventLocation]').fill('Studio B');
  await eventRow.getByRole('button', { name: 'Save changes' }).click();
  await eventRow.locator('.detail').waitFor({ state: 'hidden' });
  const edited = (await saved()).find(t => t.id === duplicate.id);
  assert.equal(edited.receipt.uid, firstEvent.receipt.uid);
  assert.equal(edited.receipt.status, 'updated');
  assert.match(edited.event.start, /T15:30/);
  const eventsFile = path.join(profile, 'calendar', 'events.json');
  const records = JSON.parse(await fs.readFile(eventsFile, 'utf8'));
  assert.equal(records.length, 1);
  assert.equal(records[0].location, 'Studio B');
  // Simulate a change at the source after the app saved its receipt.
  records[0].location = 'Studio B, north door';
  await fs.writeFile(eventsFile, JSON.stringify(records));
  const newSource = app.waitForEvent('window');
  await taskRow(firstEvent.id).locator('.row-open').dblclick();
  const eventSource = await newSource;
  await eventSource.getByText('Calendar event', { exact: true }).waitFor();
  assert.match(await eventSource.locator('p').innerText(), /15:30[\s\S]*Studio B, north door/);
  await eventSource.getByRole('button',{name:'Show card',exact:true}).click();
  await page.waitForFunction(id=>document.querySelector('[data-capsule-detail]')?.dataset.id===id,firstEvent.id);
  records[0].location='Studio B, east door';
  await fs.writeFile(eventsFile,JSON.stringify(records));
  await page.locator('#home-title').dblclick();
  await eventSource.locator('p').filter({hasText:'Studio B, east door'}).waitFor();
  await eventSource.getByRole('button',{name:'Tasks',exact:true}).click();
  await page.waitForFunction(()=>document.body.dataset.shell==='shelf');
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible())), false);
  checks.push('Create a local event, deduplicate its UID, edit it, then double-click the original card to reread the calendar');

  const smoke = await app.evaluate(async (electron, { modulePath, profile, report }) => {
    const require = process.getBuiltinModule('node:module').createRequire(modulePath);
    const { checkMedia } = require(modulePath);
    const { checkBrowser } = require('./browser-smoke.cjs');
    const { checkNativeHistory } = require('./native-history-smoke.cjs');
    const { createNativeBrowser } = require(electron.app.getAppPath() + '/native-browser.cjs');
    const path = require('node:path');
    const executable = process.env.ORVLET_CHECK_SOURCE_RUNTIME || path.resolve(process.resourcesPath,'..','SourceRuntime','chrome.exe');
    const { createMediaHost } = require(electron.app.getAppPath() + '/media.cjs');
    const { runBrowserTask } = require(electron.app.getAppPath() + '/browser.mjs');
    const main = electron.BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/ui/index.html'));
    const options = { electron, profile, owner: () => main, createMediaHost };
    return [await checkMedia(options), await checkBrowser({ ...options, runBrowserTask }),
      await checkNativeHistory({createNativeBrowser, folder:path.join(profile,'native'), executable,
        screenshot:path.join(report,'native-history-menu.png')})];
  }, { modulePath: path.resolve('Windows/test/media-smoke.cjs'), profile: path.join(profile, 'fixture-media'), report });
  checks.push(...smoke);
  if (process.platform === 'win32') {
    checks.push(await app.evaluate(async (electron, { modulePath, profile, url }) => {
      const require = process.getBuiltinModule('node:module').createRequire(modulePath);
      const path = require('node:path');
      return require(modulePath).checkWindowsSourceHost({ electron, url,
        executable: path.join(process.resourcesPath, '..', 'SourceRuntime', 'chrome.exe'),
        folder: path.join(profile, 'native-embedding') });
    }, { modulePath: path.resolve('Windows/test/source-host-windows.cjs'), profile, url }));
  }
  const { checkExtensions } = await import(pathToFileURL(path.resolve('Windows/test/extension-smoke.mjs')).href);
  checks.push(...await checkExtensions({app: () => app, page: () => page, profile, report, submit, screenshot,
    restart: async () => { await app.close(); await launch(); }}));
  const direct = url + '?from=address';
  await page.keyboard.press('Control+l');
  const field = page.locator('#web-address');
  await field.fill(direct);
  const nextPanel = app.waitForEvent('window', {timeout:15000});
  await field.press('Enter');
  const fromAddress = await nextPanel;
  await fromAddress.waitForURL('**/source/panel.html');
  await fromAddress.waitForFunction(expected => document.getElementById('address')?.value === expected,direct);
  assert.ok((await saved()).some(task => task.kind === 'link' && task.url === direct));
  checks.push('Open a web address directly from the task list with Ctrl+L and keep its source card');
  const {checkLiveCards}=await import(pathToFileURL(path.resolve('Windows/test/live-cards-smoke.mjs')).href);
  checks.push(await checkLiveCards({app,page,submit,saved,taskRow,report}));
  const {checkMusicDocuments}=await import(pathToFileURL(path.resolve('Windows/test/music-document-smoke.mjs')).href);
  checks.push(await checkMusicDocuments({app,page,profile,saved,taskRow,report}));
  const {checkCapsule}=await import(pathToFileURL(path.resolve('Windows/test/capsule-smoke.mjs')).href);
  checks.push(await checkCapsule({app,page,report}));
  await submit('Adjustable stitch counter');
  const stitch=page.locator('.task').filter({hasText:'Stitch counter'});
  await stitch.locator('.row-open').click();
  await stitch.getByRole('button',{name:'Add stitches'}).click();
  await stitch.locator('output').filter({hasText:/^2$/}).waitFor();
  await stitch.getByLabel('Increment').fill('5');
  await stitch.getByLabel('Increment').press('Tab');
  await stitch.getByRole('button',{name:'Add stitches'}).click();
  await stitch.locator('output').filter({hasText:/^7$/}).waitFor();
  assert.equal((await saved()).find(t=>t.kind==='workspace').state.stitches,7);
  await screenshot('generated-counter');
  await page.locator('#settings-open').click();
  await page.getByRole('tab',{name:'Models'}).click();
  await page.getByRole('button',{name:'Test connection'}).click();
  await page.getByText('Connected',{exact:true}).waitFor();
  await page.getByRole('tab',{name:'Access'}).click();
  await page.getByRole('button',{name:'Check setup'}).click();
  await page.locator('#access-result').waitFor();
  assert.match(await page.locator('#access-result').innerText(),/Main model\s+Ready/);
  assert.match(await page.locator('#access-result').innerText(),/Local saves\s+Ready/);
  await page.getByRole('tab',{name:'Appearance'}).click();
  const tones = page.getByRole('radiogroup',{name:'Theme',exact:true});
  const iris = tones.getByRole('radio',{name:'Iris',exact:true});
  await iris.check();
  await iris.press('ArrowRight');
  assert.ok(await tones.getByRole('radio',{name:'Mint',exact:true}).isChecked());
  await page.waitForFunction(()=>window.orvletPreferences.theme==='mint');
  await screenshot('settings-appearance');
  await page.locator('#settings-back').click();
  await app.close();await launch();
  assert.equal((await saved()).find(t=>t.kind==='workspace').state.stitches,7);
  assert.equal(await page.evaluate(()=>window.orvletPreferences.theme),'mint');
  checks.push('Run a generated task control twice, preserve its state across restart, test a model connection and retain appearance');
  await submit('Reuse Stitch counter');
  const counters=(await saved()).filter(t=>t.kind==='workspace'&&/^(?:[0-9]+\. )?Stitch counter$/.test(t.title));
  assert.equal(counters.length,2);
  assert.deepEqual(counters.map(t=>t.state.stitches).sort((a,b)=>a-b),[0,7]);
  await page.locator('#settings-open').click();
  await page.getByRole('tab',{name:'Data'}).click();
  await page.locator('#clear-interfaces').click();
  await page.locator('#cancel-clear-interfaces').click();
  assert.ok(await page.evaluate(()=>window.orvlet.savedInterfaces())>0);
  await page.locator('#clear-interfaces').click();
  await page.locator('#clear-interfaces').click();
  await page.getByText('Saved interfaces cleared',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.orvlet.savedInterfaces()),0);
  assert.ok((await saved()).some(t=>t.kind==='workspace' && t.state.stitches===7));
  await screenshot('settings-data');
  checks.push('Reuse a saved counter as an independent fresh card after restart. Cancel then confirm clearing saved interfaces and retain both tasks');
  const info = await app.evaluate(() => ({ os: process.platform, arch: process.arch, electron: process.versions.electron }));
  await fs.writeFile(path.join(report, 'summary.json'), JSON.stringify({ ...info, checks }, null, 2));
  console.log(info, checks);
} finally {
  if (app) await app.close();
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
}
