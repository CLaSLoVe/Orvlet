const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');

const clamp = (value,min,max) => Math.min(Math.max(min,max),Math.max(min,value));
function fitted(frame, area) {
  const width = Math.min(frame.width,area.width), height = Math.min(frame.height,area.height);
  return {width,height,x:clamp(frame.x,area.x+8,area.x+area.width-width-8),
    y:clamp(frame.y,area.y+8,area.y+area.height-height-8)};
}
function anchored(home,size,area) {
  const right = home.x + home.width/2 >= area.x + area.width/2;
  const bottom = home.y + home.height/2 >= area.y + area.height/2;
  return fitted({ ...size,x:right ? home.x+home.width-size.width : home.x,
    y:bottom ? home.y+home.height-size.height : home.y },area);
}
function beside(rail, size, vertical, area) {
  const right = rail.x + rail.width/2 >= area.x + area.width/2;
  const bottom = rail.y + rail.height/2 >= area.y + area.height/2;
  return fitted({...size,x:vertical ? right ? rail.x-size.width : rail.x+rail.width : right ? rail.x+rail.width-size.width : rail.x,
    y:vertical ? bottom ? rail.y+rail.height-size.height : rail.y : bottom ? rail.y-size.height : rail.y+rail.height},area);
}
function fitWindow(win, frame) {
  const current = win.getBounds();
  if (current.x !== frame.x || current.y !== frame.y || current.width !== frame.width || current.height !== frame.height) {
    win.setBounds(frame);
  }
}
function createCapsule({electron,shell,folder,background,returnFromSource,openSource,isSourceActive=()=>false}) {
  const {BrowserWindow,screen,ipcMain,Menu} = electron;
  const file = path.join(__dirname,'ui','capsule.html'), url = pathToFileURL(file).href;
  const parkFile = path.join(folder,'capsule-position.json');
  let home;
  try {
    const saved = JSON.parse(fs.readFileSync(parkFile,'utf8'));
    if (['x','y','width','height'].every(k=>Number.isSafeInteger(saved[k])) &&
        saved.width>0 && saved.height>0 && screen.getAllDisplays().some(d=> {
          const a=d.workArea, x=saved.x+saved.width/2, y=saved.y+saved.height/2;
          return x>=a.x && x<=a.x+a.width && y>=a.y && y<=a.y+a.height;
        })) home=saved;
  } catch {}
  const area=screen.getPrimaryDisplay().workArea;
  home ||= {x:area.x+area.width-178,y:area.y+80,width:136,height:40};
  let prefs={compactLayout:'vertical',compactTaskLimit:3,expandOnHover:false,inactiveStackOpacity:.55};
  let rows=[], mode='closed', selected=null, pinned=false, preview=false, active=false, ready=false;
  let hoverTimer, leaveTimer, dimTimer, commandOpen=false, commandOwner=null, pinnedOwner=null;
  let pointerInside=false,dimmed=false;
  let doubleClickInterval=500;
  const rail = new BrowserWindow({...home,show:false,frame:false,transparent:true,backgroundColor:'#00000000',hasShadow:false,
    skipTaskbar:true,alwaysOnTop:!background,resizable:false, minimizable:false,maximizable:false,title:'Orvlet',
    webPreferences:{preload:path.join(__dirname,'capsule-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  rail.removeMenu();
  rail.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  rail.webContents.on('will-navigate',e=>e.preventDefault());
  const send=(type,id,other)=>{ if(!shell.isDestroyed()) shell.webContents.send('capsule:action',{type,id,other}); };
  const vertical=()=>prefs.compactLayout!=='horizontal';
  const shown=()=>rows.filter(t=>!t.hidden&&!t.grouped).slice(0,prefs.compactTaskLimit);
  function positionDetail() {
    if(mode==='closed'||shell.isDestroyed()||rail.isDestroyed()) return;
    const anchor=rail.getBounds(), display=screen.getDisplayMatching(anchor).workArea;
    const {height}=shell.getBounds();
    const width=mode==='settings'?Math.min(520,display.width):mode==='compose'?Math.min(440,display.width):328;
    const frame=mode==='settings' ? fitted({x:Math.round(display.x+(display.width-width)/2),y:Math.round(display.y+(display.height-710)/2),width,height:Math.min(710,display.height-16)},display)
      : mode==='compose' ? fitted({x:Math.round(display.x+(display.width-width)/2),y:Math.round(display.y+display.height*.38-height/2),width,height},display)
      : beside(anchor,{height,width},vertical(),display);
    fitWindow(shell,frame);
  }
  function attention() {
    clearTimeout(dimTimer);
    const dim = !pointerInside && !rail.isFocused() && mode==='closed' && !commandOpen;
    if (dim) {
      dimTimer=setTimeout(()=>{
        if(rail.isDestroyed()) return;
        if(!dimmed){dimmed=true;resizeRail();send('idle',null,true);}
        if(!background) rail.setOpacity(Math.min(1,Math.max(.1,prefs.inactiveStackOpacity)));
        update();
      },500);
    } else {
      if(dimmed){dimmed=false;resizeRail();send('idle',null,false);}
      if(!background)rail.setOpacity(1);update();
    }
  }
  function resizeRail() {
    if (rail.isDestroyed()) return;
    const count=shown().length;
    let size=vertical()?{width:136,height:40+38*count}:{width:100+126*count,height:44};
    if(dimmed) {
      if(count===0) size={width:48,height:30};
      else if(count===1) size={width:120,height:34};
      else if(vertical()) size.height-=32;
      else size.width-=90;
    }
    const frame=anchored(home,size,screen.getDisplayMatching(home).workArea);
    home=frame;
    fitWindow(rail,frame);
    positionDetail();
  }
  function update() {
    if(ready && !rail.isDestroyed()) rail.webContents.send('capsule:state',{rows:shown(),total:rows.filter(t=>!t.grouped).length,prefs,mode,selected,pinned,dimmed,doubleClickInterval});
  }
  function dismiss() {
    returnFromSource();
    clearTimeout(leaveTimer);clearTimeout(hoverTimer);
    if(commandOpen) closeCommand();
    mode='closed'; selected=null; preview=false; pinned=false; pinnedOwner=null;
    if (!shell.isDestroyed()) shell.hide();
    send('closed'); attention(); update();
    if (active && !background && !rail.isDestroyed()) rail.showInactive();
  }
  function closeCommand(){
    if(!commandOpen) return;
    commandOpen=false;commandOwner=null;
    send('close-command');attention();
  }
  function open(type,id,transient=false,restore=false) {
    clearTimeout(leaveTimer);clearTimeout(hoverTimer);
    if(type==='compose' && (mode==='detail'||mode==='shelf'||mode==='settings'||commandOpen)) {
      if(commandOpen&&commandOwner===id){closeCommand();return;}
      commandOpen=true;commandOwner=id;
      send('separate-command',id);
      attention();
      return;
    }
    closeCommand();
    if(returnFromSource()) restore=true;
    if (!restore && type==='shelf' && mode==='shelf' && pinnedOwner && rows.some(t=>t.id===pinnedOwner)) {
      const target=pinnedOwner;pinnedOwner=null;open('detail',target);pin();return;
    }
    const same=type===mode && selected===id;
    if (!restore && same && !transient && !preview) { dismiss();return; }
    if (type==='detail' && !rows.some(t=>t.id===id)) return;
    if (!same || !restore) {
      const repin=restore && type==='detail' && pinnedOwner===id;
      pinnedOwner=(type==='shelf' && mode==='detail' && pinned)?selected:null;
      mode=type; selected=id; pinned=repin;
      send(type,id);
      if(pinnedOwner)send('shelf-from-pin',pinnedOwner);
      if(pinned)send('pin',null,true);
    }
    active=true; preview=transient; positionDetail(); attention(); update();
    if (!background) {
      if(pinnedOwner||pinned)rail.hide();else rail.showInactive();
      if (transient) shell.showInactive(); else {shell.show();shell.focus();}
    }
  }
  function returnTo(type,id=null) {
    if(type==='detail' && rows.some(row=>row.id===id)) open('detail',id,false,true);
    else if(type==='settings') open('settings',null,false,true);
    else {
      open('shelf',null,false,true);
      if(id) send('focus-task',id);
    }
  }
  function leave() {
    clearTimeout(hoverTimer);clearTimeout(leaveTimer);
    if (!preview || pinned || mode!=='detail') return;
    leaveTimer=setTimeout(()=>{
      const point=screen.getCursorScreenPoint();
      if (![rail.getBounds(),shell.getBounds()].some(r=>point.x>=r.x&&point.y>=r.y&&point.x<r.x+r.width&&point.y<r.y+r.height)) dismiss();
    },260);
  }
  function pin() {
    if(mode!=='detail') return;
    pinned=!pinned; preview=false; send('pin',null,pinned);update();
    if(!background) pinned ? rail.hide() : rail.showInactive();
  }
  function handle(type,id,other) {
    if(type==='shelf'||type==='compose'||type==='settings') return open(type,type==='compose' ? id||null : null);
    if(type==='submitted') {
      if(commandOpen) closeCommand();
      else if(mode==='compose') dismiss();
      return;
    }
    if(type==='close-command') return closeCommand();
    if(type==='hide') { active=false;dismiss();rail.hide(); return; }
    if(type==='dismiss') return dismiss();
    if(type==='pin') return pin();
    if(type==='leave') {pointerInside=false;attention();return leave();}
    if(type==='enter') {pointerInside=true;attention();clearTimeout(leaveTimer);clearTimeout(hoverTimer);return;}
    if(type==='hover') {
      pointerInside=true;attention();
      clearTimeout(hoverTimer);clearTimeout(leaveTimer);
      if(prefs.expandOnHover && !isSourceActive() && (mode==='closed'||preview)) hoverTimer=setTimeout(()=>open('detail',id,true),160);
      return;
    }
    if(type==='context') {
      const task=rows.find(t=>t.id===id);
      const template=task ? [
        {label:'Continue task',click:()=>open('compose',id)},
        {label:'Hide from strip',click:()=>send('toggle-hidden',id)},
        {label:'Archive task',click:()=>send('archive',id)},
      ] : [{label:'Settings…',click:()=>open('settings',null)},{label:'Hide strip',click:()=>handle('hide')}];
      Menu.buildFromTemplate(template).popup({window:rail});return;
    }
    const row=rows.find(t=>t.id===id);
    if(!row) return;
    if(row.activity && (type==='detail'||type==='source')) {
      if(mode!=='shelf') open('shelf',null);
      return;
    }
    if(type==='detail') return open('detail',id);
    if(type==='show-detail') return returnTo('detail',id);
    if(type==='source') {
      closeCommand();
      clearTimeout(hoverTimer);clearTimeout(leaveTimer); preview=false;
      if(!row.source) return returnTo('detail',id);
      return openSource(id).catch(error=>{returnTo('detail',id);send('source-error',id,error.message);});
    }
    if(type==='control'||(type==='move'&&rows.some(t=>t.id===other))) send(type,id,other);
  }
  ipcMain.handle('capsule:command',(event,{type,id,other})=>{
    if(event.sender!==rail.webContents||event.senderFrame!==rail.webContents.mainFrame||event.senderFrame.url!==url) throw Error('Only available in Orvlet.');
    return handle(type,id,other);
  });
  rail.on('moved',()=>{
    if(rail.isDestroyed()) return;
    home=rail.getBounds();
    try {fs.writeFileSync(parkFile+'.tmp',JSON.stringify(home));fs.renameSync(parkFile+'.tmp',parkFile);} catch {}
    positionDetail();
  });
  rail.on('focus',attention);rail.on('blur',attention);
  rail.on('closed',()=>{clearTimeout(dimTimer);clearTimeout(hoverTimer);clearTimeout(leaveTimer);ipcMain.removeHandler('capsule:command');});
  shell.on('blur',()=>{
    if (background||!shell.isEnabled()||mode==='closed'||mode==='settings'||pinned||preview) return;
    setTimeout(()=>{
      if (!shell.isDestroyed()&&!shell.isFocused()&&!rail.isDestroyed()&&!rail.isFocused()&&
          !BrowserWindow.getFocusedWindow()&&!isSourceActive()&&mode!=='settings'&&!pinned) dismiss();
    },120);
  });
  return {
    async start() {
      await rail.loadFile(file);
      if(process.platform==='win32') {
        execFile(path.join(__dirname,'source-host.exe'),['--double-click-time'],{windowsHide:true,timeout:2000},(error,output)=>{
          const ms=Number(output);
          if(!error && ms>0 && ms<=5000) {doubleClickInterval=ms;send('click-interval',null,ms);update();}
        });
      }
      ready=true;resizeRail();update();active=true;if(!background) rail.showInactive();attention();
    },
    setRows(next) { if (!Array.isArray(next)) return; const before=shown().length;rows=next;if(shown().length!==before) resizeRail();update(); },
    setPreferences(next) {prefs={...prefs,...next};resizeRail();attention();update();},
    sourceBounds(size) {const frame=rail.getBounds();return beside(frame,size,vertical(),screen.getDisplayMatching(frame).workArea);},
    open,returnTo,handle,dismiss,positionDetail,
    reveal() {active=true;if(!background) rail.showInactive();attention();},
    get mode(){return mode;},get commandOpen(){return commandOpen;},
    destroy() { if(!rail.isDestroyed()) rail.destroy(); },
  };
}
module.exports={createCapsule,anchored,beside};
