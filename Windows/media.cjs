const { setTimeout: pause } = require('node:timers/promises');
const { controlPlayer } = require('./player-controls.cjs');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const audioTypes = ['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'webm'];
const playerPage = pathToFileURL(path.join(__dirname, 'source', 'player.html')).href;
const recordPage = pathToFileURL(path.join(__dirname, 'source', 'record.html')).href;
const localToken = /^orvlet-media:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function webURL(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {}
  return null;
}

function isYouTubeSearch(url) {
  return /^(www\.|m\.)?youtube\.com$/.test(url?.hostname || '') && url.pathname === '/results';
}

function sideBounds(owner, screen, source) {
  const shell = owner.getBounds();
  const area = screen.getDisplayMatching(shell).workArea;
  const left = shell.x - area.x - 8;
  const right = area.x + area.width - shell.x - shell.width - 8;
  const space = Math.max(left, right);
  const width = Math.min(source.local ? 420 : 680, area.width, space >= 320 ? space : area.width);
  const height = Math.min(source.file ? 178 : source.local ? 310 : 640, area.height);
  const x = left >= right ? shell.x - width - 8 : shell.x + shell.width + 8;
  return {
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(shell.y, area.y + area.height - height)), width, height,
  };
}

function createMediaHost({ electron, owner, profile, emit, calendarRecord, nativeBrowser, documents, manageSourcePanel, onReturnSource, getPreferences, restoreSource, background=false }) {
  const { BrowserWindow, session, dialog, screen, Menu } = electron;
  const remote = session.fromPartition('persist:orvlet-web');
  const local = session.fromPartition('orvlet-audio');
  const registry = path.join(profile, 'selected-audio.json');
  const views = new Map();
  let tasks = new Map();
  let commands = Promise.resolve();
  const audible = new Set();
  let ownerId;

  async function holdOthers(id) {
    ownerId = id;
    for (const other of [...audible]) {
      if (other !== id && ownerId === id && tasks.has(other)) await applyMedia({id:other,action:'pause'});
    }
  }

  function playbackEvent(state) {
    if (state.playing) {
      audible.add(state.id);
      if (ownerId !== state.id) holdOthers(state.id).catch(() => {});
    } else audible.delete(state.id);
    if (tasks.get(state.id)?.kind === 'music') emit(state);
  }
  nativeBrowser?.setPlaybackListener?.(playbackEvent);

  for (const isolated of [remote, local]) {
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
    isolated.setDevicePermissionHandler(() => false);
    isolated.on('will-download', event => event.preventDefault());
  }

  function selectedPaths() {
    try {
      const paths = JSON.parse(fs.readFileSync(registry, 'utf8'));
      if (!paths || typeof paths !== 'object' || Array.isArray(paths)) throw Error();
      return paths;
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw Error('Could not read the saved audio files.');
    }
  }

  async function chooseMedia() {
    const selection = await dialog.showOpenDialog(owner(), {
      properties: ['openFile'], title: 'Choose an audio file',
      filters: [{ name: 'Audio files', extensions: audioTypes }],
    });
    if (selection.canceled || !selection.filePaths.length) return null;
    const file = selection.filePaths[0];
    if (!audioTypes.includes(path.extname(file).slice(1).toLowerCase()) || !fs.statSync(file).isFile()) {
      throw Error('Choose a supported audio file.');
    }
    const paths = selectedPaths();
    const known = Object.keys(paths).find(token => paths[token] === file && localToken.test(token));
    const url = known || 'orvlet-media:' + randomUUID();
    if (!known) {
      paths[url] = file;
      fs.mkdirSync(profile, { recursive: true });
      fs.writeFileSync(registry + '.tmp', JSON.stringify(paths), { mode: 0o600 });
      fs.renameSync(registry + '.tmp', registry);
    }
    return { url, title: path.parse(file).name };
  }

  function sourceFor(task) {
    if (!task || typeof task.id !== 'string') throw Error('Choose a saved card to open.');
    if (!['link', 'music', 'browser'].includes(task.kind)) {
      const saved = tasks.get(task.id);
      if (!saved || !saved.prompt) throw Error('The original request is unavailable.');
      return { url: recordPage, local: true, prompt: saved.prompt };
    }
    if (task.kind === 'music' && localToken.test(task.url)) {
      const file = selectedPaths()[task.url];
      if (typeof file !== 'string' || !path.isAbsolute(file) || !fs.existsSync(file)) {
        throw Error('This audio file is missing. Choose the file again.');
      }
      return { url: playerPage, local: true, file: pathToFileURL(file).href };
    }
    if (task.url) {
      const url = webURL(task.kind === 'browser' ? (task.receipt?.sourceURL || task.url) : task.url);
      if (!url) throw Error('Enter an HTTP or HTTPS source address.');
      return { url: url.href };
    }
    if (task.kind === 'music' && typeof task.query === 'string' && task.query.trim()) {
      const url = new URL('https://www.youtube.com/results');
      url.searchParams.set('search_query', task.query);
      return { url: url.href };
    }
    throw Error('This card has no source to open.');
  }

  function present(view,focus=false) {
    if (view.win.isDestroyed()) return;
    if(view.panel){view.panel.show(undefined,focus);return;}
    view.win.setBounds(sideBounds(owner(), screen, view.source));
    view.win.showInactive();
  }

  function record(view, playing) {
    if (views.get(view.task.id) !== view || !['music','link'].includes(view.task.kind)) return;
    const url = webURL(view.win.webContents.getURL());
    if (isYouTubeSearch(url)) playing = false;
    view.playing = playing;
    const update = { id: view.task.id, playing };
    if (url && playing && !isYouTubeSearch(url)) {
      const title = view.win.webContents.getTitle().replace(/\s+- YouTube$/, '').trim();
      if (title && title !== url.href) update.title = title.slice(0, 100);
      update.url = url.href;
    }
    playbackEvent(update);
  }

  function refreshLocalHeader(view) {
    const contents = view.win.webContents;
    if (contents.isDestroyed() || contents.getURL() !== view.source.url) return;
    const { theme, appearance } = getPreferences?.() || {};
    contents.send('panel:state', {title:view.task.title, options:false, theme, appearance});
  }

  function fillLocalSource(view) {
    const {source,win} = view;
    refreshLocalHeader(view);
    // The document and calendar record stay text, including when they contain markup.
    const label = source.recordLabel || 'Original request';
    const code = source.file
      ? 'document.querySelector("audio").src = ' + JSON.stringify(source.file)
      : 'document.querySelector("h2").textContent = ' + JSON.stringify(label) +
        '; document.querySelector("h2").hidden = ' + (label === view.task.title) +
        '; document.querySelector("p").textContent = ' + JSON.stringify(source.prompt);
    return win.webContents.executeJavaScriptInIsolatedWorld(1, [{code:code + '; void 0'}]);
  }

  async function sourceReady(view) {
    await view.win.loadURL(view.source.url);
    if (view.source.local) await fillLocalSource(view);
  }

  function ensureView(task, sourceOverride) {
    const current = views.get(task.id);
    if (current) return current;
    const source = sourceOverride || sourceFor(task);
    const win = new BrowserWindow({
      ...sideBounds(owner(), screen, source), parent: owner(), show: false, autoHideMenuBar: true,
      title: 'Orvlet', frame: !source.local, skipTaskbar:true, backgroundColor: electron.nativeTheme?.shouldUseDarkColors ? '#24232e' : '#faf9fe',
      webPreferences: {
        ...(source.local ? {preload:path.join(__dirname,'source','panel-preload.cjs')} : {}),
        session: source.local ? local : remote, nodeIntegration: false, sandbox: true, contextIsolation: true,
        webviewTag: false, webSecurity: true, disableDialogs: true, navigateOnDragDrop: false,
        autoplayPolicy: 'document-user-activation-required',
      },
    });
    win.removeMenu();
    const view = { task, source, win, playing: false };
    const contents = win.webContents;
    function returnToTask(destination) {
      if (onReturnSource) return onReturnSource(view.panel,destination);
      win.hide();
    }
    if (source.local) {
      const panel = {
        win,
        show(bounds = sideBounds(owner(), screen, view.source)) {
          const frame = win.getBounds();
          if (['x','y','width','height'].some(key => frame[key] !== bounds[key])) win.setBounds(bounds);
          if (!background) win.showInactive();
          refreshLocalHeader(view);
        },
        refresh: () => refreshLocalHeader(view),
      };
      view.panel = manageSourcePanel ? manageSourcePanel(panel,task) : panel;
      contents.ipc.handle('panel:action', (event, destination) => {
        if (event.sender !== contents || event.senderFrame !== contents.mainFrame || event.senderFrame.url !== source.url) {
          throw Error('This source has closed.');
        }
        if (destination !== 'shelf' && destination !== 'detail') throw Error('Unknown source action.');
        return returnToTask(destination);
      });
    }
    views.set(task.id, view);
    if (task.kind === 'browser') contents.setAudioMuted(true);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    function restrict(event, legacyURL) {
      const destination = event.url || legacyURL;
      if (source.local || !webURL(destination)) event.preventDefault();
    }
    contents.on('will-frame-navigate', restrict);
    contents.on('will-redirect', restrict);
    contents.on('will-attach-webview', event => event.preventDefault());
    function setTitle() {
      const url = webURL(contents.getURL());
      win.setTitle(source.local ? task.title + ' | Orvlet' : (url?.host || 'Source') + ' | Orvlet');
    }
    contents.on('page-title-updated', event => { event.preventDefault(); setTitle(); });
    contents.on('did-navigate', setTitle);
    contents.on('content-bounds-updated', event => event.preventDefault());
    contents.on('media-started-playing', () => record(view, true));
    contents.on('media-paused', async () => {
      record(view,false);
      const ended = await contents.executeJavaScriptInIsolatedWorld(1,[{code:'!!document.querySelector("audio:only-of-type,video")?.ended'}]).catch(()=>false);
      if (ended && views.get(task.id) === view) playbackEvent({id:task.id,playing:false,ended:true});
    });
    contents.on('render-process-gone', () => {
      record(view, false);
      if (!win.isDestroyed()) win.destroy();
    });
    function historyAction(offset) {
      if (contents.isDestroyed()) return;
      const history = contents.navigationHistory;
      if (history.canGoToOffset(offset)) history.goToOffset(offset);
    }
    contents.on('before-input-event', (event, input) => {
      if (source.local || input.type !== 'keyDown' || !input.alt || input.shift || input.control || input.meta) return;
      if (input.key === 'ArrowLeft' || input.key === 'ArrowRight') {
        event.preventDefault();
        historyAction(input.key === 'ArrowLeft' ? -1 : 1);
      }
    });
    if (!source.local) contents.on('context-menu', (event, params) => {
      if (params.isEditable || params.selectionText) return;
      event.preventDefault();
      const history = contents.navigationHistory;
      Menu.buildFromTemplate([
        { label: 'Back', enabled: history.canGoToOffset(-1), click: () => historyAction(-1) },
        { label: 'Forward', enabled: history.canGoToOffset(1), click: () => historyAction(1) },
      ]).popup({ window: win });
    });
    win.on('close', event => {
      if (source.local) {
        event.preventDefault();
        returnToTask('shelf');
      } else if (['music', 'browser'].includes(task.kind)) { event.preventDefault(); win.hide(); }
    });
    win.on('closed', () => {
      if (views.get(task.id) === view) views.delete(task.id);
    });
    view.ready = sourceReady(view).catch(() => {
      if (!win.isDestroyed()) win.destroy();
      throw Error('Could not open this source. Check the address or your connection.');
    });
    return view;
  }

  async function openSource(task,shouldPresent = () => true) {
    const saved = tasks.get(task?.id);
    if (!saved) throw Error('The card is no longer available.');
    let source;
    if (saved.kind==='document') {
      source = {url:recordPage,local:true,recordLabel:saved.filename,prompt:await documents.read(saved.workFile)};
    } else if (['weather','data'].includes(saved.kind)) {
      const {liveSource} = await import('./live-data.mjs');
      source = {url:liveSource(saved)};
    } else if (saved.kind === 'currency') {
      const { currencySourceURL } = await import('./core.mjs');
      source = { url: currencySourceURL(saved.from, saved.to) };
    } else if (saved.kind === 'calendar' && calendarRecord) {
      source = { url: recordPage, local: true, recordLabel: 'Calendar event', prompt: await calendarRecord(saved) };
    }
    if (!shouldPresent() || !tasks.has(saved.id)) return;
    source ||= sourceFor(saved);
    if (!source.local && nativeBrowser) {
      return nativeBrowser.present(saved, { url: restoreSource?.(saved,source.url) || source.url, bounds: sideBounds(owner(), screen, source), shouldPresent });
    }
    const view = ensureView(saved, source);
    await view.ready;
    if (!shouldPresent() || views.get(saved.id) !== view) return;
    // Reread the original in the existing window without replacing the live player or its scroll position.
    if (source.url === recordPage && (view.source.prompt !== source.prompt || view.source.recordLabel !== source.recordLabel)) {
      view.source = source;
      await fillLocalSource(view);
    }
    if (shouldPresent() && views.get(saved.id) === view) present(view,true);
  }

  function release(id, expectedContents) {
    audible.delete(id);
    if (!expectedContents || expectedContents.nativeBrowser) nativeBrowser?.release(id, expectedContents);
    const view = views.get(id);
    if (!view || (expectedContents && view.win.webContents !== expectedContents)) return;
    views.delete(id);
    if (!view.win.isDestroyed()) view.win.destroy();
  }

  function cancelBrowserPage(id, contents) {
    if (contents.nativeBrowser) return nativeBrowser.cancelPage(id, contents);
    const view = views.get(id);
    if (!view || view.win.webContents !== contents) return;
    if (view.provisional) release(id, contents);
    else if (!contents.isDestroyed()) contents.stop();
  }

  async function browserPage(task, { entry = task.url, signal, reload = false } = {}) {
    signal?.throwIfAborted();
    if (task?.kind !== 'browser' || !webURL(entry)) throw Error('Choose a web page for this task.');
    if (nativeBrowser) return nativeBrowser.page(task, { entry, reload, signal });
    const old = views.get(task.id);
    if (old && old.task.kind !== 'browser') release(task.id);
    const existing = views.get(task.id);
    const view = ensureView(task, { url: entry });
    view.provisional = !tasks.has(task.id);
    const contents = view.win.webContents;
    const stop = () => cancelBrowserPage(task.id, contents);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      await view.ready;
      if (existing && reload) await view.win.loadURL(entry);
      signal?.throwIfAborted();
      return view.win.webContents;
    } catch (error) {
      stop();
      throw error;
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }

  async function followHistory(contents, direction, signal) {
    signal.throwIfAborted();
    if (contents.nativeBrowser) return nativeBrowser.history(contents, direction, signal);
    const { browserURL } = await import('./browser-card.mjs');
    const history = contents.navigationHistory;
    const offset = direction === 'back' ? -1 : 1;
    if (!history.canGoToOffset(offset)) return null;
    const index = history.getActiveIndex() + offset;
    const entry = history.getEntryAtIndex(index);
    if (!browserURL(entry?.url)) throw Error('Open the source window to visit this history entry.');
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(16000)]);
    // The active index can move before Chromium commits the document. For a
    // pushState entry, only did-navigate-in-page signals that commit.
    let committed = false;
    const didCommit = () => { committed = true; };
    const didCommitInPage = (_event, _url, isMainFrame) => { if (isMainFrame) didCommit(); };
    contents.on('did-navigate', didCommit);
    contents.on('did-navigate-in-page', didCommitInPage);
    try {
      history.goToOffset(offset);
      while (!contents.isDestroyed()) {
        timeout.throwIfAborted();
        if (committed && history.getActiveIndex() === index && !contents.isLoadingMainFrame()) {
          const current = browserURL(contents.getURL());
          if (!current) throw Error('Open the source window to review this page.');
          return current;
        }
        await pause(35, undefined, { signal: timeout });
      }
      throw Error('The source window was closed.');
    } finally {
      contents.removeListener('did-navigate', didCommit);
      contents.removeListener('did-navigate-in-page', didCommitInPage);
    }
  }

  async function applyMedia({id,action,value,settings},shouldPresent=()=>true) {
    if (action === 'stop') { release(id); return {playing:false}; }
    const task = tasks.get(id);
    if (!task || !['link','music'].includes(task.kind)) throw Error('This card has no player.');
    const source = sourceFor(task);
    if (nativeBrowser && !source.local) return nativeBrowser.media(task,action,{
      url:source.url,bounds:sideBounds(owner(),screen,source),value,settings,shouldPresent,
    });
    let view = views.get(id);
    if (!view && ['state','pause'].includes(action)) return {playing:false,ready:false};
    view ||= ensureView(task);
    await view.ready;
    const request = JSON.stringify({action,value,settings});
    const state = await view.win.webContents.executeJavaScriptInIsolatedWorld(1,[{
      code:'('+controlPlayer.toString()+')('+request+')',
    }], action !== 'state');
    if (state.needsSelection) {
      if (source.file) throw Error('This audio file could not be played.');
      if (shouldPresent()) present(view);
    }
    if (action !== 'state') record(view,state.playing);
    return state;
  }

  function media(input,shouldPresent) {
    const {id,action,value} = input;
    if (!['state','play','pause','toggle','stop','seek','volume','toggleMute','repeat'].includes(action) ||
        (['volume','seek'].includes(action) && !Number.isFinite(value))) throw Error('Unknown playback control.');
    if (action === 'state') return applyMedia(input);
    const run = commands.then(async () => {
      if (action === 'play' || (action === 'toggle' && !audible.has(id))) await holdOthers(id);
      const result = await applyMedia(input,shouldPresent);
      if (result.playing) audible.add(id); else audible.delete(id);
      return result;
    });
    commands = run.catch(()=>{});
    return run;
  }

  function reconcile(next) {
    for (const task of next) {
      const old = tasks.get(task.id);
      // Explicit queue selections have a stable generation. Metadata updates
      // from the existing playing page must never replace its player.
      if (old?.kind === 'music' && old.musicSelection !== task.musicSelection) release(task.id);
    }
    tasks = new Map(next.map(task => [task.id, task]));
    nativeBrowser?.reconcile(next);
    for (const [id, view] of views) {
      const task = tasks.get(id);
      if (!task && view.provisional) continue;
      if (task) view.provisional = false;
      if (!task || task.kind !== view.task.kind
          || (task.kind === 'link' && task.url !== view.task.url)
          || (task.kind === 'currency' && (task.from !== view.task.from || task.to !== view.task.to))) {
        release(id);
      } else {
        // Music publishes its selected track URL from this very player.
        const titleChanged = task.title !== view.task.title;
        view.task = task;
        if (view.source.local && titleChanged) refreshLocalHeader(view);
      }
    }
  }

  function closeRemote() {
    for (const [id, view] of views) if (!view.source.local) release(id, view.win.webContents);
  }

  function close() {
    for (const id of views.keys()) release(id);
    nativeBrowser?.close();
  }

  return { openSource, chooseMedia, media, discoverMusic:nativeBrowser?.discoverMusic, browserPage, cancelBrowserPage, followHistory, release, reconcile, closeRemote, close, dispose: close };
}

module.exports = { createMediaHost };
