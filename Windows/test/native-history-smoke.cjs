const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const { once } = require('node:events');
const { setTimeout: pause } = require('node:timers/promises');

async function until(check) {
  const end = Date.now() + 6000;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await pause(40);
  }
  throw Error('The expected source window state did not appear.');
}

async function checkNativeHistory({ createNativeBrowser, folder, executable, screenshot }) {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    res.end(`<main><p>${req.url === '/' ? 'Library' : 'Book'}</p><a href="/volume">Details</a>
      <button onclick="history.pushState({}, '', '#section')">Next</button>
      <button onclick="location.assign('about:blank#unowned')">View</button>
      <button onclick="window.open('/popup','_blank','noopener')">More</button></main>
      <script>document.querySelectorAll = () => [];</script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = 'http://127.0.0.1:' + server.address().port + '/';
  const book = root + 'volume';
  const browser = createNativeBrowser({ folder, executable, background: true });
  try {
    await browser.configure([]);
    const card = { id: 'library', kind: 'browser', url: root };
    const page = await browser.page(card, { entry: root });
    const player = await browser.page({ ...card, id: 'audio', kind: 'music' }, { entry: root + 'music' });
    const other = await browser.page({ ...card, id: 'separate-source' }, { entry: book });
    const { pipe } = page;
    const { targetId: settings } = await pipe.send('Target.createTarget', {
      url: 'chrome://bookmarks/', newWindow: true, background: true, windowState: 'minimized',
    });
    try {
      const { sessionId } = await pipe.send('Target.attachToTarget', { targetId: settings, flatten: true });
      for (const [source, expected] of [[page, true], [player, false], [other, true]]) {
        const { windowId } = await pipe.send('Browser.getWindowForTarget', { targetId: source.targetId });
        assert.equal((await pipe.send('Runtime.evaluate', {
          expression: 'chrome.tabs.query({windowId:' + windowId + '}).then(tabs => tabs[0].mutedInfo.muted)',
          returnByValue: true, awaitPromise: true,
        }, sessionId)).result.value, expected);
        const { entries } = await source.send('Page.getNavigationHistory');
        assert.deepEqual(entries.map(entry => entry.url), [source.getURL()]);
      }
    } finally { await pipe.send('Target.closeTarget', { targetId: settings }); }
    const mouse = async (button, x, y) => {
      for (const [type, buttons] of [['mousePressed', button === 'left' ? 1 : 2], ['mouseReleased', 0]]) {
        await page.pipe.send('Input.dispatchMouseEvent', { type, button, buttons, x, y, clickCount: 1 }, page.sessionId);
      }
    };
    const alt = async (key, expected) => {
      for (const type of ['keyDown', 'keyUp']) {
        await page.pipe.send('Input.dispatchKeyEvent', { type, key, code: key,
          modifiers: 1, windowsVirtualKeyCode: key === 'ArrowLeft' ? 37 : 39 }, page.sessionId);
      }
      await until(() => page.getURL() === expected && !page.isLoadingMainFrame());
    };
    assert.equal(await page.history('back'), null);
    assert.equal((await page.pageAction({ op: 'read', role: 'page' })).text, 'Library');
    assert.equal((await page.pageAction({ op: 'click', role: 'link', label: 'Details' })).state, 'ok');
    await until(() => page.getURL() === book && !page.isLoadingMainFrame());
    assert.equal((await page.pageAction({ op: 'read', role: 'page' })).text, 'Book');
    await mouse('right', 75, 96);
    const items = await until(async () => {
      const { nodes } = await page.pipe.send('Accessibility.getFullAXTree', {}, page.sessionId);
      const items = nodes.filter(n => n.role.value === 'menuitem');
      return items.length === 2 && items;
    });
    const previous = items.find(item => item.name.value.startsWith('Back'));
    const forward = items.find(item => item.name.value.startsWith('Forward'));
    const disabled = item => item.properties.some(property => property.name === 'disabled' && property.value.value === true);
    assert.equal(disabled(previous), false);
    assert.equal(disabled(forward), true);
    if (screenshot) {
      const { data } = await page.pipe.send('Page.captureScreenshot', {}, page.sessionId);
      await fs.writeFile(screenshot, Buffer.from(data, 'base64'));
    }
    const { model } = await page.pipe.send('DOM.getBoxModel', { backendNodeId: previous.backendDOMNodeId }, page.sessionId);
    const [left, top, , , right, bottom] = model.content;
    await mouse('left', (left + right) / 2, (top + bottom) / 2);
    await until(() => page.getURL() === root && !page.isLoadingMainFrame());
    await alt('ArrowRight', book);
    await alt('ArrowLeft', root);
    await alt('ArrowRight', book);
    assert.equal((await page.pageAction({ op: 'click', role: 'button', label: 'Next' })).state, 'ok');
    assert.equal(await page.history('back'), book);
    assert.equal(await page.history('forward'), book + '#section');
    assert.equal(await page.history('back'), book);
    await page.navigate(root + 'another-book');
    assert.equal(await page.history('forward'), null);
    assert.equal(other.getURL(), book);
    assert.equal(await other.history('back'), null);
    const { nodes } = await page.send('Accessibility.getFullAXTree');
    for (const label of ['View', 'More']) {
      const button = nodes.find(n => n.role.value === 'button' && n.name.value === label);
      const { model } = await page.send('DOM.getBoxModel', { backendNodeId: button.backendDOMNodeId });
      const [left, top, , , right, bottom] = model.content;
      await mouse('left', (left + right) / 2, (top + bottom) / 2);
      await pause(200);
      assert.equal(page.getURL(), root + 'another-book');
    }
    const { targetInfos } = await pipe.send('Target.getTargets');
    assert.equal(targetInfos.some(info => info.url === root + 'popup'), false);
    const adURL='https://www.youtube.com/watch?v=orvlet-test';
    const adHTML='<div class="html5-video-player ad-showing"><video muted></video>'+
      '<button disabled class="ytp-skip-ad-button" onclick="wrong++">Wait</button>'+
      '<a class="ytp-skip-ad-button" onclick="wrong++">Shop</a>'+
      '<button class="ytp-skip-ad-button-modern" onclick="skips++">Skip</button></div>'+
      '<script>window.skips=0;window.wrong=0</script>';
    const intercept=({sessionId,method,params})=>{
      if(sessionId===player.sessionId && method==='Fetch.requestPaused') {
        const {requestId,request}=params;
        void player.send('Fetch.fulfillRequest',{requestId,responseCode:request.url===adURL?200:404,
          responseHeaders:[{name:'Content-Type',value:'text/html'}],body:Buffer.from(request.url===adURL?adHTML:'').toString('base64')});
      }
    };
    pipe.on('notification',intercept);
    try {
      await browser.setSkipAds(false);
      await player.send('Fetch.enable',{patterns:[{urlPattern:'*'}]});
      await player.navigate(adURL);
      const evaluate=async expression=>(await player.send('Runtime.evaluate',{expression,userGesture:true,returnByValue:true,awaitPromise:true})).result.value;
      assert.equal(await evaluate("(async()=>{const video=document.querySelector('video');const audio=new AudioContext();window.testAudio=audio;video.srcObject=audio.createMediaStreamDestination().stream;await video.play();return !video.paused;})()"),true);
      await pause(1100);
      assert.equal(await evaluate('skips+wrong'),0);
      await browser.setSkipAds(true);
      await until(()=>evaluate('skips>0 && wrong===0'));
    } finally {
      pipe.off('notification',intercept);
    }
    return 'Chromium source history, Alt+arrows, context menu, independent muting, blocked popups and the YouTube Skip control with the preference off/on';
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

module.exports = { checkNativeHistory };
