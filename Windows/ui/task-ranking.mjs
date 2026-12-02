// Store only anonymous task IDs, categories and decaying interaction counts.
export function taskRanking(storage, now = Date.now) {
  const key='orvlet-task-habits';
  let groups={}, entries={}, recent=new Map(), enabled=false;
  let manual=storage.getItem('orvlet-manual-order')==='true';
  const weights={open:1,control:1.5,promote:4,demote:-2,hide:-3};
  const clamp=(n,min,max)=>Math.max(min,Math.min(n,max));
  const decay=(date,t)=>2**(-Math.max(0,t-date)/(14*86400000));
  function remember(value) {
    enabled=Boolean(value);
    if(!enabled){groups={};entries={};recent.clear();storage.removeItem(key);return;}
    try {
      const stored=JSON.parse(storage.getItem(key));
      if(stored?.groups && stored?.entries){groups=stored.groups;entries=stored.entries;}
    } catch {}
  }
  function record(task,signal) {
    if(!task || !Object.hasOwn(weights,signal))return;
    const t=now(),stamp=task.id+signal, group=task.kind;
    if(t-(recent.get(stamp)??-Infinity)<10000)return;
    recent=new Map([...recent].filter(([,date])=>t-date<60000));
    recent.set(stamp,t);
    const hour=Math.floor(new Date(t).getHours()/6), weight=weights[signal];
    for(const [map,id] of [[groups,group],[entries,task.id]]) {
      const entry=map[id]||{value:0,count:0,date:t,hours:[0,0,0,0]};
      const factor=decay(entry.date,t);
      entry.value=clamp(entry.value*factor+weight,-15,30);
      entry.hours=entry.hours.map((v,i)=>clamp(v*factor+(hour===i?weight:0),-8,15));
      entry.count=Math.min(10000,entry.count+1);
      entry.date=t;
      map[id]=entry;
    }
    if(Object.keys(entries).length>128) entries=Object.fromEntries(Object.entries(entries).sort((a,b)=>b[1].date-a[1].date).slice(0,128));
    if(enabled)storage.setItem(key,JSON.stringify({groups,entries}));
  }
  function ranked(tasks,playing) {
    if(manual || Object.values(groups).reduce((sum,e)=>sum+e.count,0)<3) return tasks;
    const t=now(),hour=Math.floor(new Date(t).getHours()/6);
    function score(task){
      const own=entries[task.id],group=groups[task.kind];
      return Math.floor(((own?own.value*decay(own.date,t)*.6:0)+(group?(group.value*.3+group.hours[hour]*.1)*decay(group.date,t):0))/3);
    }
    const priority=task=>task.kind==='timer'&&(task.timerNotice||task.deadline && task.deadline-t<=60000)?2:playing.get(task.id)?1:0;
    return [...tasks].sort((a,b)=>priority(b)-priority(a)||score(b)-score(a));
  }
  return {remember,record,ranked,get manual(){return manual;},
    manualOrder(value){manual=value;storage.setItem('orvlet-manual-order',String(value));}};
}
