const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

const defaults = {
  alarmSound:'slowRise', messageSound:'bamboo', shortcut:'Alt+Space', expandOnHover:false, taskStartPolicy:'taskFirst', interfaceLanguage:'English',
  restoreLastSession:true, resumePlaybackOnLaunch:false, appearance:'dark', theme:'iris', reduceMotion:false,
  skipYouTubeAds:true, rememberLogins:false, compactLayout:'vertical', compactTaskLimit:3, inactiveStackOpacity:0.55,
};
const choices = {
  alarmSound:['slowRise','ripples','harp','canopy','silent'], messageSound:['bamboo','complete','input','pop','keys','tink','glass','silent'],
  shortcut:['Alt+Space','Control+Alt+Space','Control+Shift+Space'], taskStartPolicy:['taskFirst','interfaceFirst'],
  appearance:['system','light','dark'], theme:['iris','mint','peach','sky','rose','stone'], compactLayout:['vertical','horizontal'],
};
function accepts(key,v) {
  if (choices[key]) return choices[key].includes(v);
  if (key==='interfaceLanguage') return typeof v==='string' && v.trim().length>0 && v.length<=80;
  if (key==='compactTaskLimit') return Number.isInteger(v) && v>=1 && v<=6;
  if (key==='inactiveStackOpacity') return Number.isFinite(v) && v>=0.1 && v<=1;
  return typeof defaults[key]==='boolean' && typeof v==='boolean';
}
function openPreferences(folder) {
  const file = path.join(folder,'preferences.json');
  let state = {...defaults,rememberLogins:fs.existsSync(path.join(folder,'SourceBrowser'))};
  try {
    const saved = JSON.parse(fs.readFileSync(file,'utf8'));
    if (saved.alarmSound==='rise') saved.alarmSound='slowRise';
    if (saved.messageSound==='chime') saved.messageSound='bamboo';
    if (saved.messageSound==='tap') saved.messageSound='input';
    for (const key of Object.keys(defaults)) if (accepts(key,saved[key])) state[key]=saved[key];
  } catch (error) { if (error.code!=='ENOENT') throw Error('Could not read preferences.json.'); }
  return {
    read:()=>({...state}),
    update(change) {
      if (!change || typeof change !== 'object' || !Object.entries(change).every(([k,v])=>Object.hasOwn(defaults,k)&&accepts(k,v))) throw Error('Invalid preference.');
      const next = {...state,...change}, tmp=file+'.'+randomUUID()+'.tmp';
      try {
        fs.writeFileSync(tmp,JSON.stringify(next),{mode:0o600,flag:'wx'});
        fs.renameSync(tmp,file);
      } finally { fs.rmSync(tmp,{force:true}); }
      state=next;
      return {...state};
    },
  };
}
module.exports={openPreferences};
