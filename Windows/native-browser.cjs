const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');
const { ChromiumPipe } = require('./chromium-pipe.cjs');
const { NativePage } = require('./native-page.cjs');

const { embedSource } = require('./embed-source.cjs');

const minimizedWindow = {newWindow:true, background:true, windowState:'minimized'};

async function until(read, description, signal) {
  const end = Date.now() + 15000;
  do {
    signal?.throwIfAborted();
    const result = await read();
    if (result) return result;
    await pause(75,undefined,{ signal });
  } while (Date.now() < end);
  throw Error('The Orvlet browser did not finish ' + description + '.');
}

async function evaluate(pipe, sessionId, expression) {
  const answer = await pipe.send('Runtime.evaluate', { expression, returnByValue:true, awaitPromise:true, userGesture:true },sessionId);
  if (answer.exceptionDetails) throw Error(answer.exceptionDetails.exception?.description || 'The source window is unavailable.');
  return answer.result?.value;
}

function createNativeBrowser({ folder, executable, background = false, createPanel, onClose, keepLogins=true, skipAds=true }) {
  const guestRoot=path.join(folder,'GuestBrowserSessions');
  const data=keepLogins?path.join(folder,'SourceBrowser'):path.join(guestRoot,randomUUID());
  if (!keepLogins) {
    fs.mkdirSync(guestRoot,{mode:0o700,recursive:true});
    // Only Orvlet's single-instance process owns this folder. Recover stale guest data after a crash.
    for(const entry of fs.readdirSync(guestRoot,{withFileTypes:true})) {
      if(entry.isDirectory() && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(entry.name)) {
        try{fs.rmSync(path.join(guestRoot,entry.name),{recursive:true,force:true});}catch{}
      }
    }
  }
  const views = new Map();
  let playbackListener;
  let rows = [];
  let configured = false;
  let tasks = new Map();
  let instance;
  let starting;
  let closing;
  let configurations = Promise.resolve();

  // Chromium and extensions may open tabs without an opener (for example a welcome page).
  // Track targets we request, including a creation event that precedes its command reply.
  const ownedTargets = new Set();
  const discovered = new Set();
  let creating = 0;
  function closeUnowned(pipe) {
    if (creating || !createPanel) return;
    for (const id of discovered) {
      if (!ownedTargets.has(id)) pipe.send('Target.closeTarget',{targetId:id}).catch(()=>{});
    }
    discovered.clear();
  }
  async function createTarget(pipe,url) {
    creating++;
    try {
      const target = await pipe.send('Target.createTarget',{url,...minimizedWindow});
      ownedTargets.add(target.targetId);
      return target;
    } finally {
      creating--;
      closeUnowned(pipe);
    }
  }

  async function launch() {
    if (!fs.existsSync(executable)) throw Error('The Orvlet source runtime is missing. Extract the complete portable ZIP.');
    fs.mkdirSync(data,{recursive:true});
    const args = ['--user-data-dir=' + data, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
      '--no-startup-window','--no-first-run','--no-default-browser-check','--disable-session-crashed-bubble',
      '--disable-background-networking','--deny-permission-prompts','--autoplay-policy=user-gesture-required'];
    if (background) args.push('--headless=new','--disable-gpu','--mute-audio',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1');
    const pipe = new ChromiumPipe(executable,args);
    const state = { pipe };
    instance = state;
    pipe.once('closed', () => {
      if (instance !== state) return;
      instance = null;
      for (const [key,v] of views) if (v.pipe === pipe) { v.page?.dispose(); views.delete(key); }
      onClose?.();
    });
    try {
      pipe.on('notification', ({method,params}) => {
        if (method === 'Target.targetDestroyed') { ownedTargets.delete(params.targetId); discovered.delete(params.targetId); }
        if (method !== 'Target.targetCreated') return;
        const target = params.targetInfo;
        if (createPanel && target.type === 'page') {
          discovered.add(target.targetId);
          closeUnowned(pipe);
        } else if (target.openerId && [...views.values()].some(view => view.targetId === target.openerId)) {
          pipe.send('Target.closeTarget',{targetId:target.targetId}).catch(()=>{});
        }
      });
      await pipe.send('Target.setDiscoverTargets',{discover:true, filter:[{type:'page'}]});
      await pipe.send('Browser.setDownloadBehavior',{behavior:'deny'});
      await applyExtensions(state,rows);
      return state;
    } catch (error) {
      await pipe.stop();
      throw error;
    }
  }

  async function ensure() {
    if (closing) await closing;
    if (starting) return starting;
    if (instance && !instance.pipe.closed) return instance;
    starting = launch();
    try { return await starting; } finally { starting = null; }
  }

  async function setEnabled(pipe, id, enabled) {
    // Use Chromium's own extension manager in this profile. Disabling keeps
    // the extension's storage, filters and preferences intact.
    const {targetId} = await createTarget(pipe,'chrome://extensions/');
    try {
      const {sessionId} = await pipe.send('Target.attachToTarget',{targetId,flatten:true});
      await until(() => evaluate(pipe,sessionId,"location.href === 'chrome://extensions/' && typeof chrome.management?.setEnabled === 'function'"),'opening extension management');
      await evaluate(pipe,sessionId,"if (location.href !== 'chrome://extensions/') throw Error('Extension manager closed.'); " +
        'chrome.management.setEnabled('+JSON.stringify(id)+','+JSON.stringify(enabled)+')');
    } finally { await pipe.send('Target.closeTarget',{targetId}).catch(()=>{}); }
  }

  async function applyExtensions({pipe}, next) {
    const actual = (await pipe.send('Extensions.getExtensions')).extensions;
    function canonical(directory) {
      return fs.existsSync(directory) ? fs.realpathSync.native(directory) : path.resolve(directory);
    }
    const packages = canonical(path.join(folder,'BrowserExtensions','Packages'));
    for (const installed of actual) {
      if (!installed.path || !path.isAbsolute(installed.path)) continue;
      if (path.relative(packages,canonical(path.dirname(installed.path))) !== '') continue;
      if (!next.some(entry => entry.chromiumId === installed.id)) await pipe.send('Extensions.uninstall',{id:installed.id});
    }
    for (const entry of next) {
      const known = actual.find(e => e.id === entry.chromiumId);
      if (known && (!known.path || path.relative(canonical(known.path),canonical(entry.directory)) !== '')) {
        throw Error('This extension ID is already in use by another package in the source browser.');
      }
      if (!known && entry.enabled) {
        // Chromium puts an extension's first-run tab in its last window. Give
        // it a minimized window in our private profile when no source exists.
        const {targetInfos} = await pipe.send('Target.getTargets');
        const parking = targetInfos.some(target => target.type === 'page') ? null : await createTarget(pipe,'about:blank');
        try {
          const {id} = await pipe.send('Extensions.loadUnpacked',{path:entry.directory});
          if (id !== entry.chromiumId) throw Error('Chromium returned a different extension ID.');
        } finally {
          if (parking) await pipe.send('Target.closeTarget',{targetId:parking.targetId}).catch(()=>{});
        }
      } else if (known && known.enabled !== entry.enabled) {
        await setEnabled(pipe,entry.chromiumId,entry.enabled);
      }
    }
    const checked = (await pipe.send('Extensions.getExtensions')).extensions;
    for (const entry of next) {
      const item = checked.find(e => e.id === entry.chromiumId);
      if (entry.enabled !== Boolean(item?.enabled) || (item && item.version !== entry.version)) {
        throw Error('Chromium could not confirm the requested extension state.');
      }
    }
  }

  async function configure(enabled, all = enabled.map(e => ({...e,enabled:true}))) {
    const next = all.map(e=>({...e,enabled:enabled.some(active=>active.id===e.id)}));
    const work = configurations.then(async () => {
      if (!instance && !starting && !next.length) { rows = next; configured = true; return; }
      const previous = rows;
      rows = next;
      try {
        if (instance || starting) await applyExtensions(await ensure(),next);
        else await ensure();
        for (const [id,view] of views) {
          if (view.kind === 'extension' && !next.some(e => e.enabled && id === 'options-' + e.chromiumId)) release(id);
        }
        configured = true;
      } catch (error) {
        rows = previous;
        throw error;
      }
    });
    configurations = work.catch(()=>{});
    return work;
  }

  async function makeView(view, origin, signal) {
    const {pipe} = await ensure();
    signal?.throwIfAborted();
    view.pipe = pipe;
    const embed = createPanel && process.platform === 'win32' && !background;
    const initialURL = origin && !embed ? view.url : 'about:blank#' + view.key;
    const {targetId} = await createTarget(pipe,initialURL);
    view.targetId = targetId;
    try {
      const {sessionId} = await pipe.send('Target.attachToTarget',{targetId,flatten:true});
      if (initialURL.startsWith('about:blank#')) {
        await until(() => evaluate(pipe,sessionId,'location.href').then(url => url === initialURL),
          'preparing the embedded page',signal);
      }
      const page = new NativePage(pipe,sessionId,targetId,initialURL,origin,skipAds);
      view.page = page;
      await page.init();
      if (embed) {
        view.panel = await createPanel(view.task,page);
        await embedSource(view.panel,page,view.key);
      }
      if (view.kind === 'browser') await page.muteMedia();
      if (['music','link'].includes(view.kind)) page.on('playback',state => {
        if (views.get(view.id) === view) playbackListener?.({id:view.id,...state});
      });
      if (view.released) throw Error('The source was closed.');
      signal?.throwIfAborted();
      if (!origin || embed) await page.navigate(view.url,signal);
      return page;
    } catch (error) {
      await pipe.send('Target.closeTarget',{targetId}).catch(()=>{});
      view.page?.dispose();
      throw error;
    }
  }

  async function pageFor(task, url, reload, signal, origin = '') {
    signal?.throwIfAborted();
    await configurations;
    if (!configured) throw Error('The saved browser extensions could not be loaded. Open Browser extensions in Settings.');
    signal?.throwIfAborted();
    let view = views.get(task.id);
    if (view?.page?.isDestroyed()) { views.delete(task.id); view = null; }
    if (!view) {
      view = { key:randomUUID(), id:task.id, kind:task.kind, task, url, provisional:!tasks.has(task.id), released:false };
      views.set(task.id,view);
      const created = view;
      view.ready = makeView(view,origin,signal).catch(error => {
        if (views.get(task.id) === created) views.delete(task.id);
        throw error;
      });
    } else {
      await view.ready;
      if (reload) await view.page.navigate(url,signal);
    }
    const page = await view.ready;
    if (signal?.aborted) { cancelPage(task.id,page); signal.throwIfAborted(); }
    return page;
  }

  async function show(view,bounds,shouldPresent=()=>true,focus=false) {
    if (!view || view.released || !shouldPresent()) return;
    if (!createPanel) {
      if (background) return;
      throw Error('The Orvlet source panel is unavailable.');
    }
    if (!view.panel) {
      view.creatingPanel ||= createPanel(view.task,view.page);
      try { view.panel = await view.creatingPanel; }
      finally { view.creatingPanel = null; }
    }
    if (view.released || view.page.isDestroyed()) view.panel.dispose();
    else if (shouldPresent()) view.panel.show(bounds,focus);
  }

  // Extensions can start their options document while their service worker is
  // still initializing. A few leave an empty document until the next load.
  async function optionsReady(page, hostname) {
    const expression = `location.protocol === 'chrome-extension:' && location.hostname === ${JSON.stringify(hostname)} &&
      document.readyState !== 'loading' && Boolean(document.body?.innerText.trim() ||
      document.body?.querySelector('input,button,select,textarea,img,svg,canvas,video,iframe') ||
      Array.from(document.body?.children || []).some(el => el.shadowRoot))`;
    const rendered = async () => {
      if (page.isDestroyed()) throw Error('The extension settings window closed.');
      return evaluate(page.pipe,page.sessionId,expression).catch(error => {
        if (page.isDestroyed() || !/context|navigat/i.test(error.message)) throw error;
        return false;
      });
    };
    const wait = async duration => {
      const end = Date.now() + duration;
      do {
        if (await rendered()) return true;
        await pause(120);
      } while (Date.now() < end);
      return false;
    };
    if (await wait(3500)) return;
    if (new URL(page.getURL()).hostname !== hostname) throw Error('The extension settings page could not be opened.');
    await page.send('Page.reload');
    if (!await wait(12000)) throw Error('The extension settings page is empty. Try opening Options again.');
  }

  function release(id,expected) {
    const view = views.get(id);
    if (!view || (expected && view.page !== expected)) return;
    views.delete(id);
    view.released = true;
    if (view.page) {
      void view.pipe.send('Target.closeTarget',{targetId:view.page.targetId}).catch(()=>{});
      view.page.dispose();
    }
  }
  function cancelPage(id,page) {
    if (views.get(id)?.provisional) release(id,page);
    else if (!page.isDestroyed()) page.stop();
  }
  async function present(task,{url,bounds,shouldPresent}) {
    await pageFor(task,url,false);
    await show(views.get(task.id),bounds,shouldPresent,true);
  }
  function close() {
    for (const key of views.keys()) release(key);
    const state = instance;
    if (!state) return closing;
    if (!closing) closing = state.pipe.stop().finally(async()=>{
      if (!keepLogins) await fs.promises.rm(data,{recursive:true,force:true,maxRetries:4}).catch(()=>{});
      closing=null;
    });
    return closing;
  }

  return {
    configure, close, release, cancelPage, present,
    page: (task,{entry,reload=false,signal})=>pageFor(task,entry,reload,signal),
    async clearCache() {
      const {pipe} = await ensure();
      const target = await createTarget(pipe,'about:blank');
      try {
        const {sessionId} = await pipe.send('Target.attachToTarget',{targetId:target.targetId,flatten:true});
        await pipe.send('Network.clearBrowserCache',{},sessionId);
      } finally { await pipe.send('Target.closeTarget',target).catch(()=>{}); }
    },
    history: (page,direction,signal)=>page.history(direction,signal),
    setSkipAds(value) {
      skipAds=value;
      return Promise.all([...views.values()].map(view=>view.ready.then(()=>view.page.updateAds(skipAds)).catch(()=>{})));
    },
    setPlaybackListener(listener) { playbackListener = listener; },
    async discoverMusic(query,signal) {
      const task = {id:randomUUID(),kind:'browser'};
      const url = new URL('https://www.youtube.com/results');
      url.searchParams.set('search_query',query);
      try {
        const page = await pageFor(task,url.href,false,signal);
        for (let attempt=0;attempt<20;attempt++) {
          signal?.throwIfAborted();
          const tracks = await page.musicCandidates();
          if (tracks.length) return tracks;
          await pause(250,undefined,{signal});
        }
        return [];
      } finally { release(task.id); }
    },
    async media(task,action,{url,bounds,value,settings,shouldPresent}) {
      if (!views.has(task.id) && ['state','pause'].includes(action)) return {playing:false,ready:false};
      const page = await pageFor(task,url,false);
      const result = await page.playback(action,value,settings);
      if (result.needsSelection) await show(views.get(task.id),bounds,shouldPresent);
      return result;
    },
    reconcile(next) {
      const previous = tasks;
      tasks = new Map(next.map(task=>[task.id,task]));
      for (const [id,view] of views) {
        if (view.kind === 'extension') continue;
        const task = tasks.get(id), old = previous.get(id);
        if (!task) { if (!view.provisional) release(id); continue; }
        if (task.kind !== view.kind || (old && (
          ['link','data'].includes(task.kind) && task.url !== old.url ||
          task.kind === 'weather' && task.city !== old.city ||
          task.kind === 'currency' && (task.from !== old.from || task.to !== old.to)
        ))) release(id);
        else view.provisional = false;
      }
    },
    async open(url,shouldPresent) {
      const {hostname,protocol} = new URL(url);
      if (protocol !== 'chrome-extension:' || !rows.some(e=>e.enabled && e.chromiumId===hostname)) throw Error('Choose an enabled extension.');
      const task = {id:'options-'+hostname,kind:'extension'};
      const page = await pageFor(task,url,false,undefined,hostname);
      await show(views.get(task.id),undefined,shouldPresent,true);
      await optionsReady(page,hostname);
    },
  };
}
module.exports = { createNativeBrowser };
