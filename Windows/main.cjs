const electron = require('electron');
const { app, BrowserWindow, Menu, Tray, globalShortcut, ipcMain, screen, safeStorage } = electron;
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { openProfile } = require('./profile.cjs');
const { createSourcePanel, createSourcePresenter } = require('./source-panel.cjs');
const { createMediaHost } = require('./media.cjs');
const { registerShortcut } = require('./shortcut.cjs');
const { createCapsule } = require('./capsule.cjs');
const { createExtensionManager } = require('./extensions.cjs');
const { createNativeBrowser } = require('./native-browser.cjs');

app.setName('Orvlet');
app.setAppUserModelId('Orvlet.Desktop');
const backgroundCheck = app.commandLine.hasSwitch('orvlet-background-check') && app.commandLine.hasSwitch('user-data-dir');
if (backgroundCheck) {
  app.setPath('userData', path.resolve(app.commandLine.getSwitchValue('user-data-dir')));
  app.disableHardwareAcceleration();
  app.setActivationPolicy?.('prohibited');
}
const page = path.join(__dirname, 'ui', 'index.html');
let shell;
let tray;
let capsule;
let mediaHost;
let memory;
let nativeBrowser;
const activeRequests = new Map();
function cancelRequests(match = () => true) {
  for (const request of activeRequests.values()) if (match(request)) request.controller.abort();
}
let quitting = false;
let drainingBrowser = false;

function compose() {
  if (!shell || shell.isDestroyed()) return;
  capsule?.open('compose',null);
}

async function start() {
  const { validateTask, uniqueTitle } = await import('./core.mjs');
  const { askJSON, normalizeEndpoint } = await import('./model.mjs');
  const { createRequestRunner, AdjustablePlan } = await import('./requests.mjs');
  const { mergeCardEdits } = await import('./collection.mjs');
  const { openMemory } = await import('./memory.mjs');
  const { createCalendarService } = await import('./calendar.mjs');
  const { calendarRecord } = await import('./calendar-model.mjs');
  const { fetchRate } = await import('./rates.mjs');
  const folder = app.getPath('userData');
  const documents = require('./work-file.cjs').createDocuments(folder);
  const preferences = require('./preferences.cjs').openPreferences(folder);
  const {openMethodStore}=await import('./method-store.mjs');
  const methods=openMethodStore(folder,()=>preferences.read().interfaceLanguage);
  electron.nativeTheme.themeSource = preferences.read().appearance;
  const profile = openProfile(folder, { validateTask, normalizeEndpoint, safeStorage, preferences });
  const calendar = createCalendarService(folder, { safeStorage });
  memory = openMemory(folder, {
    summarize: async (instructions, payload) => askJSON(await profile.forRequest(), instructions, payload),
  });
  const bundledIcon = path.join(__dirname, 'icon.png');
  const icon = fs.existsSync(bundledIcon) ? bundledIcon : path.join(__dirname, '../docs/brand/orvlet-icon.png');
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
  const windowWidth = Math.min(348, width);
  const windowHeight = Math.min(480, height);
  Menu.setApplicationMenu(null);
  shell = new BrowserWindow({
    title: 'Orvlet', icon, frame:false, skipTaskbar:true,
    x: Math.max(x, x + width - windowWidth - 16), y: y + Math.floor((height - windowHeight) / 2),
    width: windowWidth, height: windowHeight, minWidth: 300, minHeight: 102,
    show: false, alwaysOnTop: !backgroundCheck, autoHideMenuBar: true, backgroundColor: '#f6f4f6',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), autoplayPolicy:'no-user-gesture-required', sandbox: true, contextIsolation: true,
      nodeIntegration: false, webviewTag: false, backgroundThrottling: false },
  });
  let commandWindow;
  shell.webContents.setWindowOpenHandler(({url,frameName}) => {
    if(url!=='about:blank'||frameName!=='orvlet-command'||!capsule?.commandOpen||shell.webContents.getURL()!==pathToFileURL(page).href) return {action:'deny'};
    const area=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width=Math.min(440,area.width),height=Math.min(152,area.height);
    return {action:'allow',overrideBrowserWindowOptions:{
      x:Math.round(area.x+(area.width-width)/2),y:Math.round(area.y+area.height*.38-height/2),
      width,height,show:false,frame:false,transparent:true,backgroundColor:'#00000000',
      alwaysOnTop:!backgroundCheck,skipTaskbar:true,resizable:false,
      autoHideMenuBar:true,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false},
    }};
  });
  shell.webContents.on('did-create-window',(child,{frameName})=>{
    if(frameName!=='orvlet-command')return;
    commandWindow=child;child.removeMenu();
    child.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    child.webContents.on('will-navigate',e=>e.preventDefault());
    child.on('blur',()=>{if(!backgroundCheck && child.isEnabled())capsule.handle('close-command');});
    child.once('closed',()=>{if(commandWindow===child){commandWindow=null;capsule.handle('close-command');}});
  });
  shell.webContents.on('will-navigate', event => event.preventDefault());
  shell.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

  const presenter = createSourcePresenter(covered => {
    if (shell.isDestroyed() || backgroundCheck || quitting) return;
    shell.setIgnoreMouseEvents(covered);
    shell.setOpacity(covered ? 0 : 1);
  }, win => {
    if (!backgroundCheck && BrowserWindow.getFocusedWindow()) win.focus();
  });
  capsule = createCapsule({electron,shell,folder,background:backgroundCheck,
    returnFromSource:()=>presenter.dismiss(),isSourceActive:()=>Boolean(presenter.current),openSource:id=>openSource({id})});
  let shortcut, preferredShortcut=preferences.read().shortcut;
  function applyShellPreferences(prefs) {
    capsule.setPreferences(prefs);
    presenter.current?.refresh?.();
    if (prefs.shortcut && prefs.shortcut!==preferredShortcut) {
      preferredShortcut=prefs.shortcut;
      if (tray) refreshTray();
    }
  }
  function refreshTray() {
    if (shortcut) globalShortcut.unregister(shortcut);
    shortcut=registerShortcut(globalShortcut,compose,preferredShortcut);
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:shortcut ? 'Ask Orvlet   '+shortcut : 'Ask Orvlet',click:compose},
      {label:'Show cards',click:()=>{capsule.dismiss();capsule.reveal();}},
      {label:'Settings…',click:()=>capsule.open('settings',null)},
      {type:'separator'},{label:'Quit Orvlet',click:()=>app.quit()},
    ]));
  }
  const sourceRuntime = backgroundCheck && process.env.ORVLET_CHECK_SOURCE_RUNTIME ||
    path.resolve(process.resourcesPath,'..','SourceRuntime','chrome.exe');
  const sizeFile = path.join(folder,'source-panel-size.json');
  let sourceSize = {width:320,height:220};
  try {
    const size = JSON.parse(fs.readFileSync(sizeFile,'utf8'));
    if (Number.isInteger(size.width) && Number.isInteger(size.height) && size.width >= 250 && size.height >= 150) sourceSize = size;
  } catch {}
  const savedSource=require('./source-session.cjs').openSourceSession(folder,profile.load(),()=>preferences.read().restoreLastSession);
  function panelBounds() {
    return capsule.sourceBounds(sourceSize);
  }
  function openSource(task) {
    return presenter.open(shouldPresent=>mediaHost.openSource(task,shouldPresent));
  }
  function onReturnSource(panel,destination) {
    if (presenter.current!==panel) return;
    const task=panel.task;
    if (task?.kind==='extension') capsule.returnTo('settings');
    else if (destination==='detail' && profile.load().some(item=>item.id===task?.id)) capsule.returnTo('detail',task.id);
    else capsule.returnTo('shelf',task?.id);
  }
  function manageSourcePanel(panel,task) {
    panel.task=task;
    panel.win.on('resized',()=>{
      if(presenter.current!==panel || backgroundCheck || panel.win.isMaximized())return;
      const {width,height}=panel.win.getBounds();
      sourceSize={width,height};
      try{fs.writeFileSync(sizeFile,JSON.stringify(sourceSize));}catch{}
    });
    return presenter.wrap(panel,panelBounds);
  }
  const keepLogins=preferences.read().rememberLogins;
  const siteSession={persistent:keepLogins,session:keepLogins?'orvlet-web':require('node:crypto').randomUUID()};
  nativeBrowser = createNativeBrowser({folder,executable:sourceRuntime,background:backgroundCheck,keepLogins,skipAds:preferences.read().skipYouTubeAds,
    async createPanel(task,page) {
      const panel=manageSourcePanel(await createSourcePanel({electron,owner:shell,task,page,bounds:panelBounds(),background:backgroundCheck,
        getPreferences:()=>preferences.read(),onReturn:destination=>onReturnSource(panel,destination)}),task);
      const remember=()=>{if(presenter.current===panel && !page.isDestroyed()) savedSource.remember(task,page.getURL());};
      const navigate=({method,sessionId,params})=>{
        if(sessionId===page.sessionId && ((method==='Page.frameNavigated'&&!params.frame.parentId) ||
          (method==='Page.navigatedWithinDocument'&&params.frameId===page.frameId)))remember();
      };
      const present=panel.show;
      panel.show=(bounds,focus)=>{present(bounds,focus);remember();};
      page.pipe.on('notification',navigate);panel.win.once('closed',()=>page.pipe.off('notification',navigate));
      return panel;
    },
  });
  const extensions = createExtensionManager(folder,{engine:nativeBrowser});
  let extensionStartupIssue;
  try { await extensions.start(); }
  catch (error) { extensionStartupIssue = error.message; }
  mediaHost = createMediaHost({
    restoreSource:(task,url)=>savedSource.restore(task,url),
    nativeBrowser,documents,manageSourcePanel,onReturnSource,getPreferences:()=>preferences.read(),background:backgroundCheck,
    electron, owner: () => shell, profile: folder,
    calendarRecord: async task => {
      const receipt = await calendar.read(task.receipt);
      const latest = calendarCard(task.id);
      if (JSON.stringify(latest.receipt) === JSON.stringify(task.receipt) &&
          JSON.stringify(receipt.event) !== JSON.stringify(task.event)) commitCalendar(task, receipt);
      return calendarRecord(receipt);
    },
    emit: state => { if (!shell.isDestroyed()) shell.webContents.send('source:state', state); },
  });
  function handle(channel, handler) {
    ipcMain.handle(channel, (event, arg) => {
      if (event.sender !== shell.webContents || event.senderFrame !== shell.webContents.mainFrame
          || event.senderFrame.url !== pathToFileURL(page).href) throw new Error('Unavailable in this window.');
      return handler(arg);
    });
  }
  handle('command:fit', value=>{
    if(!capsule.commandOpen||!commandWindow||commandWindow.isDestroyed()||!Number.isFinite(value)) return;
    const frame=commandWindow.getBounds(),area=screen.getDisplayMatching(frame).workArea;
    const height=Math.max(42,Math.min(Math.ceil(value),area.height-16));
    const y=Math.max(area.y+8,Math.min(frame.y,area.y+area.height-8-height));
    if(frame.height!==height||frame.y!==y) commandWindow.setBounds({...frame,height,y});
    if(!backgroundCheck && !commandWindow.isVisible()){commandWindow.show();commandWindow.focus();}
  });
  handle('capsule:rows', rows=>capsule.setRows(rows));
  handle('capsule:shell', ({type,id})=>capsule.handle(type,id));
  handle('window:fit', requested => {
    if (!Number.isFinite(requested)) return;
    const frame = shell.getBounds();
    const area = screen.getDisplayMatching(frame).workArea;
    const chrome = frame.height - shell.getContentBounds().height;
    const height = capsule.mode==='settings' ? Math.min(710,area.height-16) : Math.min(Math.ceil(requested)+chrome,Math.min(620,area.height));
    const y = Math.max(area.y, Math.min(frame.y, area.y + area.height - height));
    if (frame.height !== height || frame.y !== y) {shell.setBounds({ ...frame,height,y });capsule.positionDetail();}
  });
  function reconcile(tasks = profile.load()) {
    pendingAlarms=tasks.filter(t=>t.timerNotice || t.notice);
    memory.seed(tasks);
    mediaHost.reconcile(tasks);
    return tasks;
  }
  handle('cards:load', () => reconcile());
  const {reminderChange} = await import('./card-reminders.mjs');
  const {reminderValue} = await import('./core.mjs');
  function cue(channel, intensity = 'standard') {
    if (backgroundCheck || shell.isDestroyed()) return;
    const tone=preferences.read()[channel];
    if (tone !== 'silent') shell.webContents.send('reminder:cue',{tone,volume:intensity === 'gentle' ? 0.08 : intensity === 'strong' ? 0.22 : 0.14});
  }
  let pendingAlarms = [], nextRing = 0;
  function announce(task, message, delivery) {
    if (backgroundCheck || !tray) return;
    const alarm=['untilAcknowledged','whileCondition'].includes(delivery);
    cue(alarm ? 'alarmSound' : 'messageSound',task.reminder?.intensity);
    if(alarm) nextRing=Date.now()+(task.reminder?.intensity==='strong'?3000:task.reminder?.intensity==='gentle'?12000:5000);
    if (delivery!=='soundOnly') tray.displayBalloon({title:task.title,content:message,noSound:true});
  }
  function persist(tasks) {
    const previous = new Map(profile.load().map(task=>[task.id,task]));
    const alerts=[];
    for (const task of tasks) {
      const old=previous.get(task.id);
      if (!old || !task.reminder || JSON.stringify(task.reminder)!==JSON.stringify(old.reminder)) continue;
      const change=reminderChange(task.reminder,reminderValue(old),reminderValue(task));
      if (change==='withdraw') delete task.notice;
      if (change!=='deliver') continue;
      const {message,delivery}=task.reminder;
      if (delivery==='whileCondition' || delivery==='untilAcknowledged') task.notice={message,at:Date.now()};
      alerts.push({task,message,delivery});
    }
    profile.save(tasks);
    reconcile(tasks);
    for (const {task,message,delivery} of alerts) {
      memory.append(task.id,{role:'tool',text:message,id:'notice-'+crypto.randomUUID(),startedAt:Date.now()});
      announce(task,message,delivery);
    }
    if (alerts.length || tasks.some(t => previous.get(t.id)?.notice && !t.notice)) shell.webContents.send('cards:updated');
  }
  const alarmClock=setInterval(()=>{
    if (backgroundCheck || !pendingAlarms.length || Date.now()<nextRing) return;
    const wait=Math.min(...pendingAlarms.map(t=>t.reminder?.intensity==='strong'?3000:t.reminder?.intensity==='gentle'?12000:5000));
    nextRing=Date.now()+wait;
    cue('alarmSound',wait===3000?'strong':wait===12000?'gentle':'standard');
  },1000);
  alarmClock.unref();
  shell.once('closed',()=>clearInterval(alarmClock));
  const nextRefresh = new Map(), refreshing = new Set();
  const refreshClock = setInterval(() => {
    const now=Date.now(), cards=profile.load();
    for (const id of nextRefresh.keys()) if (!cards.some(t=>t.id===id)) nextRefresh.delete(id);
    for (const card of cards) {
      if (!['weather','data'].includes(card.kind) || !card.refreshSeconds || refreshing.has(card.id) ||
          Math.max(card.snapshot.observedAt+card.refreshSeconds*1000,nextRefresh.get(card.id)||0)>now) continue;
      refreshing.add(card.id);
      nextRefresh.set(card.id,now+card.refreshSeconds*1000);
      import('./public-data.mjs').then(({fetchLiveData})=>fetchLiveData(card)).then(snapshot=>{
        if (quitting || shell.isDestroyed()) return;
        const fresh=profile.load().find(t=>t.id===card.id);
        if (fresh && JSON.stringify(fresh)===JSON.stringify(card)) {
          commit({...fresh,snapshot},card.id);
          shell.webContents.send('cards:updated');
        }
      }).catch(()=>{}).finally(()=>refreshing.delete(card.id));
    }
  },5000);
  refreshClock.unref();
  shell.once('closed',()=>clearInterval(refreshClock));
  handle('cards:archive', id => {
    cancelRequests(run => run.taskId === id);
    profile.archive(id);
    reconcile();
  });
  handle('cards:archived', () => profile.archived().map(({task,archivedAt}) => ({
    id: task.id, kind: task.kind, title: task.title, archivedAt,
  })));
  function restore(id) {
    const task = profile.restore(id);
    reconcile();
    return task;
  }
  handle('cards:restore', id => restore(id).id);
  function commit(task, existingId) {
    const tasks = profile.load();
    if (existingId) {
      const index = tasks.findIndex(card => card.id === existingId);
      if (index < 0) throw new Error('The task was removed.');
      tasks[index] = task;
    } else tasks.unshift(task);
    persist(tasks);
  }
  handle('cards:save', ({ before, after }) => {
    const current = profile.load();
    const merged = mergeCardEdits(current, before, after);
    for (const task of merged) {
      const original = current.find(card => card.id === task.id);
      if (['calendar','browser','document'].includes(original?.kind) || ['calendar','browser','document'].includes(task.kind)) {
        if (!original || ['kind','receipt','event','url','prompt','workFile','filename'].some(key =>
          JSON.stringify(original[key]) !== JSON.stringify(task[key]))) throw new Error('Use the original source to update this task.');
      }
    }
    persist(merged);
  });
  const run = createRequestRunner({ profile, calendar, memory, mediaHost, documents, methods, siteSession, commit, restore });
  handle('request:run', async input => {
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(input?.requestId)) throw new Error('Invalid request ID.');
    if (activeRequests.has(input.requestId) || activeRequests.size >= 8) throw new Error('Several requests are waiting. Try again shortly.');
    const controller = new AbortController();
    const taskId = input.forceNew === true ? null : input.taskId;
    const previous = taskId && [...activeRequests.values()].filter(entry => entry.taskId === taskId).at(-1);
    if (previous && !previous.controller.signal.aborted && previous.plan.append(input.prompt)) {
      activeRequests.set(input.requestId,previous);
      try {
        const result=await previous.result;
        return {taskId:result.taskId,message:result.message};
      } finally { activeRequests.delete(input.requestId); }
    }
    const plan=new AdjustablePlan();
    const result = Promise.resolve(previous?.result).catch(() => {}).then(() => {
      controller.signal.throwIfAborted();
      return run(input, controller.signal,taskId ? plan : undefined);
    });
    activeRequests.set(input.requestId, {taskId, controller, result, plan});
    try { return await result; }
    finally { activeRequests.delete(input.requestId); }
  });
  handle('request:cancel', id => {
    activeRequests.get(id)?.controller.abort();
  });
  handle('workspace:action',async ({id,action,input})=>{
    const original=profile.load().find(t=>t.id===id);
    if (original?.kind!=='workspace') throw Error('This task is no longer available.');
    const {applyWorkspace}=await import('./workspace-actions.mjs');
    const updated=await applyWorkspace(original,action,input);
    if (JSON.stringify(profile.load().find(t=>t.id===id))!==JSON.stringify(original)) throw Error('This card changed. Reopen it and try again.');
    commit(updated,id);
    return updated;
  });
  handle('preferences:read', () => ({...preferences.read(),registeredShortcut:shortcut||null}));
  handle('preferences:update', async change => {
    const state=preferences.update(change);
    if ('skipYouTubeAds' in change) await nativeBrowser.setSkipAds(state.skipYouTubeAds);
    if ('alarmSound' in change) cue('alarmSound');
    if ('messageSound' in change) cue('messageSound');
    electron.nativeTheme.themeSource=state.appearance;
    applyShellPreferences(state);
    return {...state,registeredShortcut:shortcut||null};
  });
  handle('model:connections',()=>profile.connections());
  handle('model:remove',id=>profile.removeConnection(id));
  handle('model:test',draft=>profile.testConnection(draft,askJSON));
  handle('access:check',async () => {
    const status={shortcut:shortcut||'Unavailable',storage:'Ready',model:'Not configured',calendar:'Unavailable'};
    const probe=path.join(folder,'storage-check-'+crypto.randomUUID());
    try {
      fs.writeFileSync(probe,'Orvlet',{flag:'wx',mode:0o600});
      if (fs.readFileSync(probe,'utf8')!=='Orvlet') status.storage='Unavailable';
    } catch {status.storage='Unavailable';}
    finally {fs.rmSync(probe,{force:true});}
    if (profile.settings().model) {
      try {
        const reply=await askJSON(await profile.forRequest(),'Reply with the JSON object {"connected":true}.','Connection test');
        status.model=reply?.connected===true?'Ready':'Unexpected response';
      } catch {status.model='Check model settings';}
    }
    const calendars=await calendar.list().catch(()=>[]);
    if(calendars.length) status.calendar=calendars.length===1?'On-device calendar ready':'Ready';
    return status;
  });
  handle('diagnostics:copy',async ()=>{
    electron.clipboard.writeText(JSON.stringify({version:app.getVersion(),platform:process.platform,
      architecture:process.arch,chromium:process.versions.chrome,activeTasks:profile.load().length,
      extensions:(await extensions.list()).length,modelConfigured:Boolean(profile.settings().model)},null,2));
  });
  handle('data:saved-interfaces',()=>methods.count());
  handle('browser:bound-control',async ({id,index,observedAt})=>{
    const card=profile.load().find(t=>t.id===id && t.kind==='browser');
    if(!card?.receipt.layout || card.receipt.observedAt!==observedAt ||
        (index!==null && (!Number.isInteger(index)||!card.receipt.layout.actions[index])))throw Error('Reopen the current page card.');
    const {runBrowserTask}=await import('./browser.mjs');
    const receipt=await runBrowserTask({task:card,prompt:index===null?'Refresh':'Use page control',mediaHost,
      layout:card.receipt.layout,buttonIndex:index===null?undefined:index});
    if(JSON.stringify(profile.load().find(t=>t.id===id))!==JSON.stringify(card))throw Error('The card changed. Reopen it to continue.');
    commit({...card,receipt},id);
  });
  handle('data:clear-interfaces',()=>methods.clear());
  handle('data:clear-web-cache',async ()=>{
    await nativeBrowser.clearCache();
    await electron.session.fromPartition('persist:orvlet-web').clearCache();
  });
  handle('model:read', () => profile.settings());
  handle('extensions:list', async () => {
    if (extensionStartupIssue) {
      const issue = extensionStartupIssue;
      extensionStartupIssue = null;
      throw Error(issue);
    }
    return extensions.list();
  });
  handle('extensions:choose', async () => {
    const {canceled,filePaths} = await electron.dialog.showOpenDialog(shell, {
      properties:['openDirectory'],title:'Choose an unpacked browser extension',
    });
    return canceled || !filePaths.length ? null : extensions.prepare(filePaths[0]);
  });
  handle('extensions:cancel', token => extensions.cancel(token));
  handle('extensions:install', token => extensions.install(token));
  handle('extensions:enable', ({id,enabled}) => extensions.enable(id,enabled));
  handle('extensions:remove', id => extensions.remove(id));
  handle('extensions:open', id => presenter.open(shouldPresent=>extensions.open(id,shouldPresent)));
  handle('model:save', settings => profile.saveSettings(settings));
  handle('memory:review', () => memory.review());
  handle('memory:history', id => memory.history(id));
  handle('memory:enabled', () => memory.isEnabled());
  handle('memory:set-enabled', enabled => {
    if (!enabled) cancelRequests();
    return memory.setEnabled(enabled);
  });
  handle('memory:forget', value => {
    cancelRequests();
    return memory.forget(value);
  });
  handle('memory:clear', ({ scope, taskId }) => {
    cancelRequests();
    if (scope === 'all') memory.clearAll();
    else if (scope === 'sites') memory.clearSites();
    else if (scope === 'task') memory.clearTask(taskId);
    else throw new Error('Choose which memory to clear.');
  });
  function calendarCard(id) {
    const task = profile.load().find(t => t.id === id && t.kind === 'calendar');
    if (!task) throw new Error('Choose an existing calendar event.');
    return task;
  }
  function commitCalendar(task, receipt) {
    const others = profile.load().filter(card => card.id !== task.id);
    const title = receipt.event.title === task.event.title ? task.title : uniqueTitle(receipt.event.title, others);
    commit({ ...task, title, receipt, event: receipt.event }, task.id);
  }
  handle('calendar:edit', async ({ taskId, event }) => {
    const task = calendarCard(taskId);
    const receipt = await calendar.save(event, { previous: task.receipt });
    commitCalendar(task, receipt);
  });
  handle('calendar:export', async id => {
    const task = calendarCard(id);
    const data = await calendar.ics(task.receipt);
    const { canceled, filePath } = await electron.dialog.showSaveDialog(shell, {
      defaultPath: 'event.ics', filters: [{ name: 'Calendar event', extensions: ['ics'] }],
    });
    if (!canceled && filePath) await fs.promises.writeFile(filePath, data, 'utf8');
  });
  handle('calendar:account', () => calendar.account());
  handle('calendar:connect', id => calendar.connect(id));
  handle('calendar:login', () => calendar.finishLogin());
  handle('calendar:disconnect', () => calendar.disconnect());
  handle('source:refresh-data', async ({id,city,day,unit}) => {
    const saved = profile.load().find(task => task.id === id);
    if (!saved || !['weather','data'].includes(saved.kind)) throw Error('Choose a saved data card.');
    const {fetchLiveData} = await import('./public-data.mjs');
    const draft = saved.kind === 'weather' ? {...saved,city,day,unit} : saved;
    return fetchLiveData(draft);
  });
  handle('currency:rate', pair => fetchRate(pair));
  handle('document:choose', () => documents.attach(electron.dialog,shell));
  handle('source:choose', () => mediaHost.chooseMedia());
  handle('source:open', openSource);
  handle('source:control', command => mediaHost.media(command,presenter.guard()));
  handle('timer:finished', ({ id }) => {
    const task=profile.load().find(t=>t.id===id && t.kind==='timer' && t.timerNotice);
    if (task) announce(task,'Time is up','untilAcknowledged');
  });

  if (!backgroundCheck) {
    tray = new Tray(icon);
    tray.setToolTip('Orvlet');
    tray.on('click', compose);
    refreshTray();
    shell.on('close', event => {
      if (!quitting) { event.preventDefault(); capsule.dismiss(); }
    });
  }
  await shell.loadFile(page);
  await capsule.start();
  applyShellPreferences(preferences.read());
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', compose);
  app.on('before-quit', event => {
    quitting = true;
    cancelRequests();
    const closing = nativeBrowser?.close();
    mediaHost?.close();
    if (!closing) return;
    event.preventDefault();
    if (drainingBrowser) return;
    drainingBrowser = true;
    closing.finally(() => app.quit());
  });
  app.on('will-quit', () => { globalShortcut.unregisterAll(); capsule?.destroy(); mediaHost?.dispose(); memory?.close(); tray?.destroy(); });
  app.whenReady().then(start).catch(error => {
    if (!backgroundCheck) electron.dialog.showErrorBox('Orvlet could not start', error.message);
    console.error(error.message);
    app.exit(1);
  });
} else {
  app.quit();
}
