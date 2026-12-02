const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('capsule',{
  command:(type,id,other)=>ipcRenderer.invoke('capsule:command',{type,id,other}),
  onState:callback=>ipcRenderer.on('capsule:state',(_event,state)=>callback(state)),
});
