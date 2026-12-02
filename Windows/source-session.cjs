const fs=require('node:fs');
const path=require('node:path');

function sourceKey(task) {
  if(!['browser','link','music'].includes(task?.kind)) return null;
  return task.url || task.query || null;
}
function webURL(value) {
  try {
    const url=new URL(value);
    return ['http:','https:'].includes(url.protocol)&&url.hostname&&!url.username&&!url.password ? url.href : null;
  } catch {return null;}
}
// Only the last user-presented source is eligible for dormant startup restore.
// Files, extension settings and background agent pages have separate owners.
function openSourceSession(folder,activeTasks,enabled) {
  const file=path.join(folder,'last-source.json');
  let previous, lastWritten='';
  try {
    const saved=JSON.parse(fs.readFileSync(file,'utf8'));
    if(webURL(saved?.url) && activeTasks.some(task=>task.id===saved.id && sourceKey(task)===saved.source)) previous=saved;
  } catch {}
  return {
    restore(task,original) {
      return enabled() && task.id===previous?.id && sourceKey(task)===previous.source ? previous.url : original;
    },
    remember(task,address) {
      const source=sourceKey(task),url=webURL(address);
      if(!source||!url) return;
      const snapshot={id:task.id,source,url};
      const text=JSON.stringify(snapshot);
      if(text===lastWritten)return;
      try {
        fs.writeFileSync(file+'.tmp',text,{mode:0o600});fs.renameSync(file+'.tmp',file);
        lastWritten=text;
        previous=snapshot;
      } catch {}
    },
  };
}
module.exports={openSourceSession};
