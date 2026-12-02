const assert = require('node:assert/strict');
const http = require('node:http');

async function checkBrowser({ electron, owner, profile, createMediaHost, runBrowserTask }) {
  const windows = [];
  let contextItems;
  let presentations = 0;
  function HiddenWindow(options) {
    assert.equal(options.show, false);
    const w = new electron.BrowserWindow({ ...options, paintWhenInitiallyHidden: true });
    w.showInactive = () => { presentations++; };
    windows.push(w);
    return w;
  }
  const host = createMediaHost({ electron: { ...electron, BrowserWindow: HiddenWindow,
    Menu: { buildFromTemplate: template => ({ popup: () => { contextItems = template; } }) },
    session: electron.session, screen: electron.screen, dialog: electron.dialog }, owner, profile, emit() {} });
  let signedIn = false;
  const catalog = `<main><h1>Reading room</h1><label>Search catalogue<input id="q" type="search"></label>
    <label>Collection<select id="collection"><option>Books</option><option>Audio</option></select></label>
    <button id="search">Search</button><section id="results"></section></main>
    <script>search.onclick = () => setTimeout(() => {
      if (q.value === "acoustics" && collection.value === "Audio") {
        results.innerHTML = '<a href="/guide" target="_blank">Acoustic Guide</a>';
      }
    }, 120);</script>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/favorites' && !signedIn) { res.writeHead(302, { Location: '/login' }); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    const pages = {
      '/': catalog,
      '/guide': '<main><h1>Acoustic Guide</h1><dl><dt>Release date</dt><dd>February 18, 2027</dd></dl><p>Local-only-page-excerpt</p></main>',
      '/login': '<main><h1>Sign in</h1><input type="password" value="synthetic-private-input"></main>',
      '/favorites': '<main><h1>Favorites</h1><p>Saved book</p></main>',
      '/buttons': '<main><button>Publish</button><a href="/guide">Details</a><a href="/other">Details</a></main>',
      '/board-a': '<main><dl><dt>Departure</dt><dd>08:15</dd></dl><button>Next</button></main>',
      '/board-b': '<main><dl><dt>Departure</dt><dd>10:40</dd></dl><button onclick="document.querySelector(\'dd\').textContent=\'11:20\'">Next</button></main>',
      '/board-c': '<main><dl><dt>Departure</dt><dd>15:00</dd></dl><button>Publish</button></main>',
    };
    res.end('<!doctype html><meta charset="utf-8">' + (pages[req.url] || '<main>Article</main>'));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = 'In ' + origin + '/ search for acoustics, select Audio, click Search, open Acoustic Guide and read its Release date.';
  const task = { id: 'browser-catalogue', kind: 'browser', title: 'Acoustic Guide', url: origin + '/', prompt: request };
  const observations = [];
  const known = new Map();
  const observed = event => {
    observations.push(event);
    if (event.status === 'success') known.delete(event.url);
    else known.set(event.url, event.status);
  };
  const work = (card, prompt, ask, signal, memoryContext) => runBrowserTask({ task: card, prompt, mediaHost: host, ask, signal, memoryContext,
    siteHint: url => known.get(url), observeSite: observed });
  try {
    const modelInput = [];
    let receipt = await work(task, request, async (_rules, state) => {
      modelInput.push(state);
      return { steps: [
        { op: 'fill', label: 'Search catalogue', value: 'acoustics' },
        { op: 'select', label: 'Collection', value: 'Audio' },
        { op: 'click', role: 'button', label: 'Search' },
        { op: 'click', role: 'link', label: 'Acoustic Guide' },
        { op: 'read', role: 'text', label: 'Release date', near: true },
      ] };
    });
    assert.equal(receipt.status, 'done', receipt.text);
    assert.equal(receipt.text, 'February 18, 2027');
    assert.equal(receipt.sourceURL, origin + '/guide');
    assert.equal(modelInput.length, 1);
    assert.equal(JSON.stringify(modelInput).includes('Local-only-page-excerpt'), false);
    assert.equal(JSON.stringify(modelInput).includes(origin), false);
    assert.equal(presentations, 0);
    assert.equal(windows[0].isVisible(), false);
    const catalogue = { ...task, receipt };
    host.reconcile([catalogue]);
    await host.openSource(catalogue);
    assert.equal(windows.length, 1);
    assert.equal(windows[0].webContents.getURL(), receipt.sourceURL);

    const noPlanner = () => { throw Error('Single-step history commands must work without a model.'); };
    const page = windows[0].webContents;
    function menuItems() {
      page.emit('context-menu', { preventDefault() {} }, { isEditable: false, selectionText: '' });
      return contextItems;
    }
    const follow = prompt => work(catalogue, prompt, noPlanner);
    assert.deepEqual(menuItems().map(i => [i.label,i.enabled]), [['Back',true],['Forward',false]],
      JSON.stringify({ active: page.navigationHistory.getActiveIndex(), at: page.navigationHistory.canGoToOffset(-1),
        pages: page.navigationHistory.getAllEntries().map(e => new URL(e.url).pathname) }));
    assert.equal((await follow('返回上一页')).sourceURL, origin + '/');
    const boundary = await follow('Go back');
    assert.equal(boundary.status, 'handoff');
    assert.match(boundary.text, /No previous page/);
    assert.equal((await follow('浏览器前进')).sourceURL, origin + '/guide');
    assert.match((await follow('Go forward')).text, /No forward page/);
    await page.executeJavaScript('history.pushState({}, "", "#section")');
    const compound = await work(catalogue, 'Go back and read Release date.', async () => ({
      steps: [{ op:'back' },{ op:'read', role:'text', label:'Release date', near:true }],
    }));
    assert.equal(compound.text, 'February 18, 2027');
    assert.equal(compound.sourceURL, origin + '/guide');
    const afterMenu = new Promise(resolve => page.once('did-navigate-in-page', resolve));
    menuItems().find(item => item.label === 'Forward').click();
    await afterMenu;
    assert.equal(page.getURL(), origin + '/guide#section');

    // A new address supplied for this same task branches from the actual page
    // and retains the native history. A stale receipt must never reload over it.
    await follow('Back');
    const changed = { ...catalogue, url:origin + '/buttons' };
    await host.browserPage(changed, { entry:changed.url, reload:true });
    host.reconcile([changed]);
    assert.equal(windows.length, 1);
    assert.equal(page.getURL(), changed.url);
    assert.equal(page.navigationHistory.getActiveIndex(), page.navigationHistory.length() - 1,
      JSON.stringify(page.navigationHistory.getAllEntries().map(e => e.url.replace(origin, ''))));
    assert.match((await work(changed, 'Go forward', noPlanner)).text, /No forward page/);
    assert.equal((await work(changed, 'Go back', noPlanner)).sourceURL, origin + '/guide');
    const cancel = new AbortController();
    await assert.rejects(work(changed, 'Read the room', async () => {
      cancel.abort();
      return { steps:[{ op:'back' }] };
    }, cancel.signal), { name:'AbortError' });
    assert.equal(page.isDestroyed(), false);
    assert.equal(page.getURL(), origin + '/guide');
    assert.equal((await work(changed, 'Go forward', noPlanner)).sourceURL, origin + '/buttons');
    assert.equal(presentations, 1);

    const login = { id: 'browser-saved', kind: 'browser', title: 'Favorites', url: origin + '/favorites',
      prompt: 'Read this page ' + origin + '/favorites' };
    const calls = () => { throw Error('A simple read or sign-in handoff should not contact the model.'); };
    receipt = await work(login, login.prompt, calls);
    assert.equal(receipt.status, 'handoff');
    assert.equal(receipt.sourceURL, login.url);
    assert.equal(observations.at(-1).status, 'loginRequired');
    assert.equal(observations.at(-1).url, login.url);
    assert.equal(windows.at(-1).webContents.getURL(), origin + '/login');
    assert.match((await work({ ...login, receipt }, 'Back', noPlanner)).text, /No previous page/);
    assert.equal(page.getURL(), origin + '/buttons');
    assert.ok(!JSON.stringify(receipt).includes('synthetic-private-input'));
    assert.equal(presentations, 1);
    host.reconcile([catalogue, { ...login, receipt }]);
    await host.openSource(login);
    assert.equal(presentations, 2);
    signedIn = true; // The test site now recognizes the session on the original entry.
    const finished = await work({ ...login, receipt }, 'Continue', calls);
    assert.equal(finished.status, 'done');
    assert.match(finished.text, /Saved book/);
    assert.equal(known.has(login.url), false);
    assert.equal(observations.at(-1).status, 'success');
    assert.equal(windows.length, 2);

    const buttons = { ...task, id: 'browser-buttons', url: origin + '/buttons' };
    receipt = await work(buttons, 'Open Details', async () => ({ steps: [{ op: 'click', role: 'link', label: 'Details' }] }));
    assert.equal(receipt.status, 'handoff');
    assert.match(receipt.text, /Several visible items/);
    receipt = await work(buttons, 'Check Publish', async () => ({ steps: [{ op: 'click', role: 'button', label: 'Publish' }] }));
    assert.equal(receipt.status, 'handoff');
    assert.match(receipt.text, /Complete this action/);
    const stop = new AbortController();
    const running = work(buttons, 'Read the result', async () => {
      stop.abort();
      return { steps: [{ op: 'click', role: 'button', label: 'Publish' }] };
    }, stop.signal);
    await assert.rejects(running, { name: 'AbortError' });
    assert.equal(windows.at(-1).isDestroyed(), true);
    const remembered = { ...task, id: 'browser-remembered' };
    const memory = { facts: [{ kind: 'constraint', topic: 'Collection', quote: 'Use Books for Collection' }], recent: [
      { role: 'user', text: 'For Search catalogue use acoustics.' },
      { role: 'tool', text: 'internal-only-output' }, { role: 'assistant', text: 'assistant-only-output' },
      { role: 'user', text: 'Use Audio for Collection instead.' },
    ] };
    const usePreferences = 'Search the catalogue using my saved filters, open Acoustic Guide and read its Release date.';
    const setCollection = value => ({ op: 'select', label: 'Collection', value });
    for (const stale of ['Books', 'internal-only-output', 'assistant-only-output']) {
      await assert.rejects(work(remembered, usePreferences, async () => ({ steps: [setCollection(stale)] }), undefined, memory), /exact field value/);
    }
    const result = await work(remembered, usePreferences, async (_rules, state) => {
      assert.ok(state.memory.recent.includes('Use Audio for Collection instead.'));
      assert.ok(!JSON.stringify(state.memory).includes('only-output'));
      return { steps: [{ op: 'fill', label: 'Search catalogue', value: 'acoustics' }, setCollection('Audio'),
        { op: 'click', role: 'button', label: 'Search' }, { op: 'click', role: 'link', label: 'Acoustic Guide' },
        { op: 'read', role: 'text', label: 'Release date', near: true }] };
    }, undefined, memory);
    assert.equal(result.text, 'February 18, 2027');
    const restored = { ...remembered, receipt: result };
    host.reconcile([restored]);
    host.release(restored.id); // Restart the owned view and follow up on the last verified page.
    const recheck = await work(restored, 'Read this page', calls);
    assert.equal(recheck.sourceURL, origin + '/guide');
    assert.match(recheck.text, /Acoustic Guide/);
    const board=(id,url)=>({id,kind:'browser',url:origin+url,title:'Departure'});
    host.reconcile([board('board-a','/board-a'),board('board-b','/board-b'),board('board-c','/board-c'),board('board-missing','/guide')]);
    const markup={html:'<section class="times"><small data-bind="label1"></small><strong class="time" data-bind="reading1"></strong><button data-action="action1"></button></section>',
      css:'.times{display:grid;gap:6px}.time{font-size:28px;color:var(--accent)}'};
    const first=await work(board('board-a','/board-a'),'Read Departure and keep Next on the card.',async()=>({
      steps:[{op:'read',role:'text',label:'Departure',near:true}],actions:[{op:'click',role:'button',label:'Next'}],markup}));
    assert.deepEqual(first.readings,['08:15']);assert.equal(first.layout.actions[0].label,'Next');
    assert.deepEqual(first.layout.markup,markup);
    const second=board('board-b','/board-b');
    const runLayout=(task,layout,buttonIndex)=>runBrowserTask({task,prompt:'Reuse Departure',mediaHost:host,layout,buttonIndex});
    const later=await runLayout(second,first.layout);
    assert.deepEqual(later.readings,['10:40']);
    assert.deepEqual(later.layout.markup,markup);
    const after=await runLayout({...second,receipt:later},later.layout,0);
    assert.deepEqual(after.readings,['11:20']);
    const noButton=await runLayout(board('board-c','/board-c'),first.layout);
    assert.deepEqual(noButton.readings,['15:00']);assert.deepEqual(noButton.layout.actions,[]);
    const absent=await runLayout(board('board-missing','/guide'),first.layout);
    assert.equal(absent.status,'handoff');assert.equal(absent.layout,undefined);assert.doesNotMatch(absent.text,/08:15/);
    host.reconcile([]);
    assert.ok(windows.every(w => w.isDestroyed()));
    return 'App-owned Chromium searched, read, resumed sign-in and verified back/forward across pages, same-document state, cancellation and separate task windows';
  } finally {
    host.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
module.exports = { checkBrowser };
