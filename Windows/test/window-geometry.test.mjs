import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createCapsule} from '../capsule.cjs';

test('changing the theme keeps stationary task and capsule windows in place',async t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'orvlet-geometry-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const windows=[];
  class Window extends EventEmitter {
    constructor(bounds) {
      super();
      this.webContents=new EventEmitter();
      this.webContents.setWindowOpenHandler=this.webContents.send=()=>{};
      this.bounds=bounds;
      this.moves=[];
      windows.push(this);
    }
    removeMenu() {}
    loadFile() {}
    isFocused(){return false;}
    isDestroyed(){return false;}
    getBounds(){const {x,y,width,height}=this.bounds;return {x,y,width,height};}
    setBounds(frame){this.bounds=frame;this.moves.push(frame);}
    destroy(){this.emit('closed');}
  }
  const area={x:0,y:0,width:1200,height:900};
  const display={workArea:area};
  const shell=new Window({x:50,y:50,width:300,height:200});
  const capsule=createCapsule({shell,folder,background:true,returnFromSource:()=>{},
    electron:{BrowserWindow:Window,screen:{getPrimaryDisplay:()=>display,getDisplayMatching:()=>display},
      ipcMain:{handle(){},removeHandler(){}}}});
  t.after(()=>capsule.destroy());
  await capsule.start();
  capsule.open('settings',null);
  windows.forEach(win=>win.moves.length=0);
  for(const theme of ['mint','peach','iris'])capsule.setPreferences({theme});
  assert.deepEqual(windows.map(win=>win.moves.length),[0,0]);
  capsule.setPreferences({compactLayout:'horizontal'});
  assert.equal(windows[1].moves.length,1);
});
