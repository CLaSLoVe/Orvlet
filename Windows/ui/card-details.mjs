import { button, errorText, field, node } from './elements.mjs';
import { remainingMs, timerChange, nextClockEnd } from '../core.mjs';

function picker(label,name,items,value) {
  const wrap = node('label','',label), select = node('select');
  select.name = name;
  for (const [id,title] of items) select.append(new Option(title,id));
  select.value = String(value);
  wrap.append(select);
  return wrap;
}

export function clockFields(form, task) {
  const zone = field('Time zone','zone',task.zone);
  zone.lastChild.required = true;
  zone.lastChild.setAttribute('list','zones');
  const zones = node('datalist');
  zones.id = 'zones';
  for (const name of ['UTC', ...Intl.supportedValuesOf('timeZone')]) zones.append(new Option(name,name));
  const style = picker('Time format','hourStyle',[['24h','24-hour'],['12h','12-hour']],task.hourStyle ?? '24h');
  const extra = node('div','fields');
  function addZone(value) {
    const row=node('div','actions');
    const input=field('Compare with','otherZone',value);
    input.lastChild.setAttribute('list','zones');
    input.lastChild.required=true;
    row.append(input,button('Remove','subtle-button',()=>{row.remove();read();}));
    extra.append(row);
    return input.lastChild;
  }
  for (const name of task.otherZones || []) addZone(name);
  const add=button('Add time zone','secondary',()=>{if (extra.children.length<5) addZone('').focus();read();});
  const reading = node('output','record-text');
  function read() {
    add.disabled=extra.children.length>=5;
    try {
      reading.value=[zone.lastChild.value,...Array.from(extra.querySelectorAll('input'),i=>i.value).filter(Boolean)].map(name=>{
        const now=new Date(), opts={timeZone:name};
        const date=new Intl.DateTimeFormat(undefined,{...opts,weekday:'short',month:'short',day:'numeric'}).format(now);
        const time=new Intl.DateTimeFormat(undefined,{...opts,hour:'2-digit',minute:'2-digit',
          hourCycle:style.lastChild.value==='12h'?'h12':'h23',timeZoneName:'shortOffset'}).format(now);
        return name.split('/').at(-1).replaceAll('_',' ')+' · '+date+' · '+time;
      }).join('\n');
    } catch { reading.value='Choose a valid time zone.'; }
  }
  reading.dataset.liveClock='true';
  reading.addEventListener('clock-tick',read);
  form.append(reading,zone,zones,extra,add,style);
  form.addEventListener('input',read);
  read();
}

export function liveFields(form, task, currentTask, store) {
  const readings = node('div','readings live-readings');
  const source = node('p','explanation');
  const issue = node('p','message');
  issue.setAttribute('role','status');
  const weather = task.kind === 'weather';
  if (weather) {
    const city = field('City','city',task.city);
    city.lastChild.maxLength=100;
    city.lastChild.required=true;
    const selectors=node('div','card-pair');
    selectors.append(picker('Forecast','day',[[0,'Today'],[1,'Tomorrow'],[2,'In 2 days']],task.day),
      picker('Temperature unit','unit',[['C','°C'],['F','°F']],task.unit));
    form.append(city,selectors);
  }
  function display(snapshot) {
    readings.replaceChildren(...snapshot.readings.map(r => {
      const line = node('div','reading');
      line.append(node('span','result-label',r.label),node('output','result-number',r.value));
      return line;
    }));
    source.textContent = [new URL(snapshot.source).hostname,snapshot.date,new Date(snapshot.observedAt).toLocaleString()].filter(Boolean).join(' · ');
  }
  function changes() {
    return weather ? {city:form.elements.city.value.trim(),day:Number(form.elements.day.value),unit:form.elements.unit.value} : {};
  }
  async function fetchChanges(force = false) {
    const before = currentTask();
    if (!before) return;
    const draft = changes();
    if (!force && Object.keys(draft).every(k=>before[k] === draft[k])) return {...draft,snapshot:before.snapshot};
    const snapshot = await window.orvlet.refreshData({id:task.id,...draft});
    if (!form.isConnected || JSON.stringify(changes()) !== JSON.stringify(draft) || currentTask()?.snapshot !== before.snapshot) return;
    return {...draft,snapshot};
  }
  const refresh = button('Refresh','secondary',async () => {
    refresh.disabled = true;
    try {
      const result = await fetchChanges(true);
      if (result) { store(result); display(result.snapshot); issue.textContent=''; }
    } catch (error) { issue.textContent=errorText(error); }
    finally { refresh.disabled=false; }
  });
  display(task.snapshot);
  const foot=node('div','reading-source');
  foot.append(source,refresh);
  form.prepend(readings);
  form.append(foot,issue);
  return fetchChanges;
}

export function timerFields(form, task, all, change, start, current, select) {
  const name = field('Timer name (optional)','newTimerName','');
  name.lastChild.maxLength = 80;
  const minutes = field('Duration (minutes)','minutes',task.durationMs / 60000,'number');
  Object.assign(minutes.lastChild,{min:String(1/60000),max:'10080',step:'any',required:true});
  const mode = picker('Unit','timerMode',[['seconds','Seconds'],['minutes','Minutes'],['hours','Hours'],['clock','End time']],'minutes');
  const units={seconds:1000,minutes:60000,hours:3600000};
  let previousUnit='minutes';
  const until = field('End time','endTime','','time');
  const now = new Date(Date.now()+60000);
  until.lastChild.value = [now.getHours(),now.getMinutes()].map(v=>String(v).padStart(2,'0')).join(':');
  until.hidden=true;
  mode.addEventListener('change',()=>{
    const unit=mode.lastChild.value;
    if (unit!=='clock') {
      const old=minutes.lastChild.valueAsNumber;
      if (Number.isFinite(old)) minutes.lastChild.value=old*units[previousUnit]/units[unit];
      minutes.firstChild.textContent='Duration ('+unit+')';
      minutes.lastChild.max=String(604800000/units[unit]);
      minutes.lastChild.min=String(1/units[unit]);
      previousUnit=unit;
    }
    minutes.hidden=unit==='clock';
    minutes.lastChild.disabled=minutes.hidden;
    until.hidden=!minutes.hidden;
    until.lastChild.disabled=until.hidden;
  });
  const presets = node('div','actions');
  for(const n of [5,15,25,60]) presets.append(button(n===60?'1 hr':n+' min','subtle-button',()=>{
    mode.lastChild.value=n===60?'hours':'minutes'; mode.lastChild.dispatchEvent(new Event('change')); minutes.lastChild.value=n===60?1:n;
  }));
  const duration = () => mode.lastChild.value === 'clock' ? nextClockEnd(until.lastChild.value)-Date.now()
    : Math.round(minutes.lastChild.valueAsNumber * units[mode.lastChild.value]);
  const actions = node('div','actions');
  if (remainingMs(task)>0) {
    actions.append(button('Add a minute','secondary',()=>change(timerChange(current(),'addMinute'))),
      button('Stop timer','secondary',()=>change(timerChange(current(),'stop'))));
  }
  if(!task.timerLauncher)actions.append(button('Restart','secondary',()=>change(timerChange(current(),'restart'))));
  if (task.timerNotice) actions.prepend(button('Dismiss alarm','secondary',()=>change({...current(),timerNotice:false})));
  const add = node('details','preference');
  add.open=Boolean(task.timerLauncher);
  add.append(node('summary','','New timer'),name,button('Start timer','primary',()=>{
    const durationMs=duration();
    if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs>604800000) return;
    const subject=name.lastChild.value.trim();
    start({kind:'timer',durationMs,...(subject?{title:subject}:{})},subject || 'Timer');
  }));
  const others=all.filter(t=>t.kind==='timer' && t.id!==task.id && !t.timerLauncher);
  if(others.length) {
    const group=node('details','preference');
    group.append(node('summary','','Timers ('+(others.length+Number(!task.timerLauncher))+')'));
    for(const t of others){
      const status=t.deadline?'Ends '+new Date(t.deadline).toLocaleTimeString():remainingMs(t)>0?'Paused':t.timerNotice?'Time is up':'Stopped';
      group.append(button(t.title+' · '+status,'subtle-button',()=>select(t.id)));
    }
    form.append(group);
  }
  const durationControls=node('div','card-pair');
  durationControls.append(minutes,until,mode);
  form.append(actions,durationControls,presets,add);
  const entries = all.flatMap(t => (t.kind === 'timer' ? (t.timerHistory || []).map(e=>({...e,title:e.title || t.title})) : []))
    .sort((a,b)=>b.at-a.at);
  if(entries.length) {
    const history=node('details','preference');
    history.append(node('summary','','History ('+entries.length+')'));
    for(const row of entries.slice(0,100)) history.append(node('p','explanation',row.title+' · '+row.state+' · '+new Date(row.at).toLocaleString()));
    form.append(history);
  }
  return duration;
}
