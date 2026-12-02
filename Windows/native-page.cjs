const {controlPlayer,musicCandidates} = require('./player-controls.cjs');
const { EventEmitter } = require('node:events');
const { setTimeout: pause } = require('node:timers/promises');
const { watchHistory, presentHistory } = require('./native-history.cjs');

const fs = require('node:fs');
const path = require('node:path');
const packagedHelper = path.join(__dirname,'source','adblock-helper.js');
let adHelper;
function adSource(enabled) {
  adHelper ??= fs.readFileSync(fs.existsSync(packagedHelper) ? packagedHelper :
    path.join(__dirname,'..','Orvlet','Resources','adblock-helper.js'),'utf8');
  return adHelper.replace('__ORVLET_ADBLOCK_ENABLED__',String(enabled));
}

const worldName = 'OrvletSourceControls';
const playbackBinding = 'orvletPlaybackChanged';

function restrictSourceNavigation() {
  if (!['http:', 'https:'].includes(location.protocol)) return;
  const web = raw => {
    try {
      const url = new URL(raw, location.href);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    } catch { return false; }
  };
  navigation.addEventListener('navigate', e => {
    if (e.cancelable && !web(e.destination.url)) e.preventDefault();
  });
  for (const type of ['click', 'auxclick', 'submit']) window.addEventListener(type, event => {
    const link = event.composedPath().find(el => el instanceof HTMLAnchorElement || el instanceof HTMLAreaElement);
    const form = event.type === 'submit' && event.target;
    const url = link?.href || (form && (event.submitter?.getAttribute('formaction') || form.action));
    const target = link?.target || (form && (event.submitter?.formTarget || form.target));
    if ((url && !web(url)) || (target && !['_self', '_parent', '_top'].includes(target.toLowerCase()))) event.preventDefault();
  }, true);
}

// Chromium installs these functions only in this source window's isolated world.
function watchPlayback() {
  if (window !== window.top || !['http:', 'https:'].includes(location.protocol)) return;
  function changed(event) {
    if (!event.isTrusted || !(event.target instanceof HTMLMediaElement)) return;
    window.orvletPlaybackChanged(JSON.stringify({
      playing: Array.from(document.querySelectorAll('audio,video')).some(el => !el.paused && !el.ended),
      ended: event.type === 'ended' && !window.__orvletAds?.isAd(), url: location.href, title: document.title.slice(0, 160),
    }));
  }
  for (const name of ['playing', 'pause', 'ended', 'emptied']) document.addEventListener(name, changed, true);
}

class NativePage extends EventEmitter {
  constructor(pipe, sessionId, targetId, initialURL, optionsOrigin = '', skipAds = true) {
    super();
    if (optionsOrigin && !/^[a-p]{32}$/.test(optionsOrigin)) throw Error('Choose an installed extension.');
    this.nativeBrowser = true;
    this.pipe = pipe;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.url = initialURL;
    this.bootstrap = initialURL;
    this.optionsOrigin = optionsOrigin;
    this.skipAds = skipAds;
    this.contexts = new Map();
    this.revision = 0;
    this.loading = false;
    this.closed = false;
    this.navigation = new AbortController();
    this.onMessage = this.onMessage.bind(this);
    this.onClose = () => this.dispose();
    pipe.on('notification', this.onMessage);
    pipe.on('closed', this.onClose);
  }

  send(method, params = {}) {
    if (this.closed) throw Error('The source window was closed.');
    return this.pipe.send(method, params, this.sessionId);
  }

  async init() {
    const { browserURL } = await import('./browser-card.mjs');
    this.browserURL = browserURL;
    await this.send('Page.enable');
    const { frameTree } = await this.send('Page.getFrameTree');
    this.commitFrame(frameTree.frame);
    if (!this.optionsOrigin) {
      await this.send('Runtime.enable');
      for (const name of [playbackBinding, 'orvletHistoryCommand']) {
        await this.send('Runtime.addBinding', { name, executionContextName: worldName });
      }
      await this.send('Page.addScriptToEvaluateOnNewDocument', {
        worldName, source: [restrictSourceNavigation, watchPlayback, watchHistory].map(fn => '(' + fn.toString() + ')()').join(';'), runImmediately: true,
      });
      await this.updateAds(this.skipAds);
    }
    return this;
  }

  async updateAds(enabled) {
    if (this.optionsOrigin || this.closed) return;
    if (this.adScript) await this.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:this.adScript});
    const source=adSource(enabled)+';window.__orvletAds?.setEnabled('+String(enabled)+');';
    this.adScript=(await this.send('Page.addScriptToEvaluateOnNewDocument',{worldName,source,runImmediately:true})).identifier;
  }

  commitFrame(frame) {
    this.frameId = frame.id;
    this.url = frame.url + (frame.urlFragment || '');
    this.unreachable = Boolean(frame.unreachableUrl);
    this.revision++;
    // A newly created target can report its initial empty document while
    // Chromium is still committing the requested extension page.
    if (this.bootstrap && ['', ':', 'about:blank'].includes(this.url)) return;
    if ((this.bootstrap?.startsWith('about:blank#') && this.url === this.bootstrap) || this.url === this.muteURL || this.unreachable) return;
    let permitted = false;
    try {
      const url = new URL(this.url);
      permitted = this.optionsOrigin ? url.protocol === 'chrome-extension:' && url.hostname === this.optionsOrigin
        : ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    } catch {}
    if (!permitted) {
      this.pipe.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {});
      this.dispose();
    } else this.bootstrap = null;
  }

  onMessage({ sessionId, method, params }) {
    if (method === 'Target.detachedFromTarget' && params.sessionId === this.sessionId) { this.dispose(); return; }
    if (sessionId !== this.sessionId) return;
    if (method === 'Inspector.detached' || method === 'Inspector.targetCrashed') { this.dispose(); return; }
    if (method === 'Page.frameNavigated' && !params.frame.parentId) { this.commitFrame(params.frame); return; }
    if (method === 'Page.navigatedWithinDocument' && params.frameId === this.frameId) {
      this.url = params.url;
      this.revision++;
      return;
    }
    if (params.frameId && params.frameId === this.frameId) {
      if (method === 'Page.frameStartedNavigating') this.emit('did-start-navigation', null, { url: params.url, isMainFrame: true });
      if (method === 'Page.frameStartedLoading') this.loading = true;
      if (method === 'Page.frameStoppedLoading') this.loading = false;
    }
    if (method === 'Runtime.executionContextCreated') {
      const context = params.context;
      if (context.name === worldName && !context.auxData?.isDefault) this.contexts.set(context.id, context);
    }
    if (method === 'Runtime.executionContextDestroyed') this.contexts.delete(params.executionContextId);
    if (method === 'Runtime.executionContextsCleared') this.contexts.clear();
    if (method !== 'Runtime.bindingCalled' || this.contexts.get(params.executionContextId)?.auxData?.frameId !== this.frameId) return;
    if (params.name === 'orvletHistoryCommand') {
      if (params.payload === 'focus-address') this.emit('focus-address');
      else if (params.payload === 'return-tasks') this.emit('return-tasks');
      else this.manualHistory(params.payload).catch(() => {});
    } else if (params.name === playbackBinding) {
      let state;
      try { state = JSON.parse(params.payload); } catch { return; }
      if (state.url !== this.url || !this.browserURL(state.url) || typeof state.playing !== 'boolean') return;
      const { hostname, pathname } = new URL(state.url);
      const search = /(?:^|\.)youtube\.com$/i.test(hostname) && pathname === '/results';
      const playing = state.playing && !search;
      const update = { playing, ended:state.ended === true };
      if (playing) {
        update.url = this.url;
        const title = String(state.title || '').replace(/\s+- YouTube$/, '').trim();
        if (title && title !== this.url) update.title = title.slice(0, 100);
      }
      this.emit('playback', update);
    }
  }

  getURL() { return this.url; }
  isLoadingMainFrame() { return this.loading; }
  isDestroyed() { return this.closed; }

  async muteMedia() {
    if (this.optionsOrigin || !this.bootstrap?.startsWith('about:blank#') || this.url !== this.bootstrap) {
      throw Error('Could not prepare the source tab.');
    }
    // This trusted Chromium page can mute its own tab, including Web Audio
    // and cross-origin players. No other task or tab is queried.
    this.muteURL = 'chrome://bookmarks/';
    try {
      await this.navigateWith('Page.navigate', { url: this.muteURL });
      const { result } = await this.send('Runtime.evaluate', { expression: `(async () => {
        if (location.href !== 'chrome://bookmarks/') return false;
        const tab = await chrome.tabs.getCurrent();
        return (await chrome.tabs.update(tab.id, { muted: true })).mutedInfo.muted;
      })()`, returnByValue: true, awaitPromise: true });
      if (result?.value !== true) throw Error('Could not mute the source tab.');
    } finally { this.muteURL = null; }
  }

  async navigate(url, signal) {
    let destination;
    if (this.optionsOrigin) {
      const parsed = new URL(url);
      if (parsed.protocol === 'chrome-extension:' && parsed.hostname === this.optionsOrigin && !parsed.username && !parsed.password) destination = parsed.href;
    } else destination = this.browserURL(url);
    if (!destination) throw Error('Choose a valid source address.');
    const firstDocument = Boolean(this.bootstrap) && !this.optionsOrigin;
    const committed = await this.navigateWith('Page.navigate', { url: destination }, signal);
    if (firstDocument) await this.send('Page.resetNavigationHistory');
    return committed;
  }

  async history(direction, signal) {
    signal?.throwIfAborted();
    if (direction !== 'back' && direction !== 'forward') throw Error('Choose a browser history direction.');
    if (this.optionsOrigin) throw Error('Open the source window to visit this history entry.');
    const { currentIndex, entries } = await this.send('Page.getNavigationHistory');
    const entry = entries[currentIndex + (direction === 'back' ? -1 : 1)];
    if (!entry || /^about:blank(?:#|$)/.test(entry.url)) return null;
    if (!this.browserURL(entry.url)) throw Error('Open the source window to visit this history entry.');
    return this.navigateWith('Page.navigateToHistoryEntry', { entryId: entry.id }, signal);
  }

  async manualHistory(request) {
    if (request === 'back' || request === 'forward') return this.history(request);
    const { x, y } = JSON.parse(request);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const before = this.revision;
    const { entries, currentIndex } = await this.send('Page.getNavigationHistory');
    if (before !== this.revision) return;
    return this.#runInSource(presentHistory, { x, y,
      back: Boolean(this.browserURL(entries[currentIndex - 1]?.url)),
      forward: Boolean(this.browserURL(entries[currentIndex + 1]?.url)),
    });
  }

  async navigateWith(method, params, signal) {
    const before = this.revision;
    const local = this.navigation.signal;
    const signals = [local, AbortSignal.timeout(18000)];
    if (signal) signals.push(signal);
    const active = AbortSignal.any(signals);
    active.throwIfAborted();
    let cancel;
    const cancelled = new Promise((_, reject) => {
      cancel = () => {
        if (!this.closed && !local.aborted) this.send('Page.stopLoading').catch(() => {});
        reject(active.reason);
      };
      active.addEventListener('abort', cancel, { once: true });
    });
    try {
      const result = await Promise.race([this.send(method, params), cancelled]);
      if (result.errorText || result.isDownload) throw Error('Could not open this source.');
      while (this.revision === before || this.loading) await pause(35, undefined, { signal: active });
      active.throwIfAborted();
      if (this.unreachable) throw Error('Could not load the source page.');
      if (params.entryId !== undefined) {
        const { entries, currentIndex } = await this.send('Page.getNavigationHistory');
        if (entries[currentIndex]?.id !== params.entryId) throw Error('The source moved to another history entry.');
        if (!this.browserURL(this.url)) throw Error('Open the source window to review this page.');
      }
      return this.url;
    } finally {
      active.removeEventListener('abort', cancel);
    }
  }

  async #runInSource(fn, argument, userGesture = false) {
    if (this.optionsOrigin || !this.browserURL(this.url) || this.unreachable) throw Error('Open the source window to continue.');
    const frameId = this.frameId;
    const { executionContextId } = await this.send('Page.createIsolatedWorld', { frameId, worldName });
    const context = this.contexts.get(executionContextId);
    if (!context?.uniqueId || context.auxData.frameId !== frameId) throw Error('The source page changed. Try again.');
    const { result, exceptionDetails } = await this.send('Runtime.callFunctionOn', {
      uniqueContextId: context.uniqueId, functionDeclaration: fn.toString(), arguments: [{ value: argument }],
      returnByValue: true, awaitPromise: true, userGesture,
    });
    if (exceptionDetails || !result?.value) throw Error('The source page changed. Try again.');
    return result.value;
  }

  async pageAction(step) {
    const { pageAction } = await import('./browser-dom.mjs');
    return this.#runInSource(pageAction, step);
  }

  playback(action, value, settings) {
    return this.#runInSource(controlPlayer,{action,value,settings},action !== 'state');
  }

  musicCandidates() { return this.#runInSource(musicCandidates); }

  stop() {
    this.navigation.abort();
    this.navigation = new AbortController();
    if (!this.closed) this.send('Page.stopLoading').catch(() => {});
  }

  dispose() {
    if (this.closed) return;
    this.closed = true;
    this.loading = false;
    this.navigation.abort(new Error('The source window was closed.'));
    this.pipe.off('notification', this.onMessage);
    this.pipe.off('closed', this.onClose);
    this.contexts.clear();
    this.emit('destroyed');
    this.removeAllListeners();
  }
}

module.exports = { NativePage };
