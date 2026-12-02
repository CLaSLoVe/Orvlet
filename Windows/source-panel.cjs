const path = require('node:path');
const { pathToFileURL } = require('node:url');

const panelFile = path.join(__dirname, 'source', 'panel.html');
const panelURL = pathToFileURL(panelFile).href;

function webAddress(raw, allowBare = false) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(allowBare && !value.includes('://') ? 'https://' + value : value);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

async function createSourcePanel({ electron, owner, task, page, bounds, background, getPreferences, onReturn, onClose }) {
  const title = task.title || (page.optionsOrigin ? 'Extension settings' : 'Source');
  const win = new electron.BrowserWindow({
    ...bounds, parent: typeof owner === 'function' ? owner() : owner, title: title + ' | Orvlet',
    frame: false, minWidth: 240, minHeight: 120, show: false, skipTaskbar: true, autoHideMenuBar: true,
    backgroundColor: electron.nativeTheme.shouldUseDarkColors ? '#24232e' : '#faf9fe',
    webPreferences: {
      preload: path.join(__dirname, 'source', 'panel-preload.cjs'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, webviewTag: false, devTools: false,
      partition: 'orvlet-source-controls', navigateOnDragDrop: false,
    },
  });
  const contents = win.webContents;
  win.removeMenu();
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-frame-navigate', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());

  function trustedFrame(event) {
    return event.sender === contents && event.senderFrame === contents.mainFrame && event.senderFrame.url === panelURL;
  }
  let generation = 0;
  async function update() {
    const stamp = ++generation;
    const options = Boolean(page.optionsOrigin);
    let address = options ? '' : webAddress(page.getURL()) || '';
    let back = false, forward = false;
    if (!options && !page.isDestroyed()) {
      try {
        const { entries, currentIndex } = await page.send('Page.getNavigationHistory');
        address = webAddress(entries[currentIndex]?.url) || '';
        back = Boolean(webAddress(entries[currentIndex - 1]?.url));
        forward = Boolean(webAddress(entries[currentIndex + 1]?.url));
      } catch {}
    }
    if (stamp !== generation || contents.isDestroyed() || contents.getURL() !== panelURL) return;
    const { appearance, theme } = getPreferences?.() || {};
    contents.send('panel:state', { options, address, title, back, forward, appearance, theme });
  }

  function leave(destination) {
    if (onReturn) return onReturn(destination);
    win.hide();
    onClose?.();
  }
  contents.ipc.handle('panel:action', async (event, action, draft) => {
    if (!trustedFrame(event) || page.isDestroyed()) throw Error('This source has closed.');
    if (action === 'shelf' || (action === 'detail' && !page.optionsOrigin)) return leave(action);
    if (action === 'reload') await page.send('Page.reload');
    else if (page.optionsOrigin) throw Error('This page belongs to the installed extension.');
    else if (action === 'back' || action === 'forward') await page.history(action);
    else if (action === 'navigate') {
      const url = webAddress(draft, true);
      if (!url) throw Error('Enter a valid web address.');
      await page.navigate(url);
    } else if (action === 'external') {
      const current = webAddress(page.getURL());
      if (!current) throw Error('There is no web address to open.');
      await electron.shell.openExternal(current);
      if (!win.isDestroyed() && !page.isDestroyed() && webAddress(page.getURL()) === current) {
        if (task.kind === 'music') await page.playback('pause').catch(() => {});
        if (!win.isDestroyed() && webAddress(page.getURL()) === current) win.close();
      }
    } else throw Error('Unknown browser action.');
    await update();
  });

  function committed({ method, sessionId, params }) {
    if (sessionId !== page.sessionId) return;
    if ((method === 'Page.frameNavigated' && !params.frame.parentId) ||
        (['Page.navigatedWithinDocument','Page.frameStoppedLoading'].includes(method) && params.frameId === page.frameId)) void update();
  }
  function focusAddress() {
    if (win.isDestroyed() || page.optionsOrigin || (!win.isVisible() && !background)) return;
    if (!background) { win.focus(); contents.focus(); }
    contents.send('panel:focus-address');
  }
  function show(nextBounds) {
    if (nextBounds) {
      const previous = win.getBounds();
      if (['x','y','width','height'].some(k => previous[k] !== nextBounds[k])) win.setBounds(nextBounds);
    }
    if (!background) win.showInactive();
    void update();
  }
  function dispose() {
    if (!win.isDestroyed()) win.destroy();
  }
  const returnToTasks = () => leave('shelf');
  win.on('page-title-updated', event => event.preventDefault());
  win.on('close', event => {
    event.preventDefault();
    leave('shelf');
  });
  page.pipe.on('notification', committed);
  page.on('focus-address', focusAddress);
  page.on('return-tasks', returnToTasks);
  page.once('destroyed', dispose);
  win.once('closed', () => {
    page.pipe.off('notification', committed);
    page.off('focus-address', focusAddress);
    page.off('return-tasks', returnToTasks);
    page.off('destroyed', dispose);
  });
  let chromeHeight;
  try {
    await win.loadFile(panelFile);
    await update();
    // Only the local toolbar is measured. A hidden web page need not be laid
    // out for background music or navigation to start.
    chromeHeight = await contents.executeJavaScriptInIsolatedWorld(1, [{code:
      'document.getElementById("source-header").offsetHeight' +
      (page.optionsOrigin ? '' : ' + document.getElementById("source-navigation").offsetHeight')}]);
  } catch (error) {
    dispose();
    throw error;
  }
  return { win, show, dispose, chromeHeight, refresh: update };
}

// The task window stays covered for the entire handoff between two source panels.
function createSourcePresenter(setCovered,focusPanel) {
  let current = null;
  let generation = 0;
  let pending = false;
  function guard() {
    const request = generation;
    return () => request === generation;
  }
  function leave(panel) {
    if (panel !== current) return;
    current = null;
    setCovered(false);
  }
  return {
    get current() { return current; },
    guard,
    async open(operation) {
      generation++;
      pending = true;
      const stillRequested = guard();
      try {
        return await operation(stillRequested);
      } catch (error) {
        if (stillRequested()) throw error;
      } finally {
        if (stillRequested()) pending = false;
      }
    },
    wrap(panel, bounds) {
      const show = panel.show;
      panel.win.on('hide', () => leave(panel));
      panel.win.on('closed', () => leave(panel));
      panel.show = (_requestedBounds,focus=false) => {
        const previous = current;
        show(bounds());
        current = panel;
        if (!previous) setCovered(true);
        if (focus) focusPanel?.(panel.win);
        if (previous && previous !== panel && !previous.win.isDestroyed()) previous.win.hide();
      };
      return panel;
    },
    dismiss() {
      const wasActive = Boolean(current || pending);
      generation++;
      pending = false;
      const panel = current;
      if (panel) {
        if (!panel.win.isDestroyed()) panel.win.hide();
        leave(panel);
      }
      return wasActive;
    },
  };
}
module.exports = { createSourcePanel, createSourcePresenter };
