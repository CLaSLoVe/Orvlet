const localTrack = /^orvlet-media:[\da-f-]{36}$/i;
export function trackOf(task) {
  if (!task?.url || (!localTrack.test(task.url) && !/^https?:\/\//i.test(task.url))) return null;
  return {url:task.url, title:String(task.title || task.url).slice(0,100)};
}

export function insertTracks(task,tracks,placement) {
  const existing = task?.musicQueue || {previous:[],upcoming:[]};
  const current = trackOf(task);
  const queue = {previous:[...existing.previous], upcoming:[...existing.upcoming]};
  const seen = new Set(placement === 'replace' ? [] : [current?.url,...queue.upcoming.map(t=>t.url)]);
  const additions = tracks.filter(track => trackOf(track) && !seen.has(track.url) && seen.add(track.url));
  if (placement === 'replace' && additions.length) {
    if (current && current.url !== additions[0].url) queue.previous = [...queue.previous,current].slice(-30);
    const selected=new Set(additions.map(t=>t.url));
    queue.upcoming=[...additions.slice(1),...queue.upcoming.filter(t=>!selected.has(t.url))].slice(0,50);
    return { ...additions[0],musicQueue:queue,musicSelection:crypto.randomUUID() };
  }
  queue.upcoming = (placement === 'next' ? [...additions,...queue.upcoming] : [...queue.upcoming,...additions]).slice(0,50);
  return {musicQueue:queue};
}

export function queueAction(task,action,index=0,before=0) {
  const queue = task.musicQueue;
  if (!queue || !Number.isInteger(index) || index<0) return null;
  const previous = [...queue.previous], upcoming = [...queue.upcoming], current = trackOf(task);
  if (action === 'previous') {
    const selected = previous.pop();
    if (!selected) return null;
    if (current) upcoming.unshift(current);
    return {...task,...selected,musicSelection:crypto.randomUUID(),musicQueue:{previous,upcoming:upcoming.slice(0,50)}};
  }
  if (index >= upcoming.length) return null;
  const [selected] = upcoming.splice(index,1);
  if (action === 'next') {
    if (current) previous.push(current);
    return {...task,...selected,musicSelection:crypto.randomUUID(),musicQueue:{previous:previous.slice(-30),upcoming}};
  }
  if (action === 'move' && Number.isInteger(before)) upcoming.splice(Math.max(0,before-(before>index?1:0)),0,selected);
  else if (action !== 'remove') return null;
  return {...task,musicQueue:{previous,upcoming}};
}

export function musicPlacement(prompt) {
  if (/\b(?:play next|queue next)\b|插播|下一首播放/i.test(prompt)) return 'next';
  if (/^(?:queue|enqueue)\b|\badd.+(?:to (?:the |my )?queue|up next)\b|加入.*(?:队列|播放列表)|加到.*(?:队列|播放列表)/i.test(prompt)) return 'append';
  return 'replace';
}

// Older Windows releases saved each confirmed song as a separate music card.
// Keep independent players and retain each merged card with its conversation in the archive.
export function migrateMusicShelf(shelf,now=Date.now()) {
  const isSavedSong=t=>{
    if(t.kind!=='music'||t.independentPlayer||t.musicSelection||t.musicQueue||typeof t.url!=='string')return false;
    try {
      const url=new URL(t.url);
      return /^(?:www\.|m\.)?youtube\.com$/.test(url.hostname)&&url.pathname==='/watch'&&/^[a-zA-Z0-9_-]{11}$/.test(url.searchParams.get('v')||'');
    } catch{return false;}
  };
  const songs=shelf.active.filter(isSavedSong);
  if(songs.length<2)return shelf;
  const [owner,...others]=songs;
  const retired=others.slice(0,50);
  const update=insertTracks(owner,retired.map(trackOf),'append');
  const ids=new Set(retired.map(t=>t.id));
  return {...shelf,active:shelf.active.filter(t=>!ids.has(t.id)).map(t=>t.id===owner.id?{...t,...update}:t),
    archived:[...retired.map(task=>({task:{...task,independentPlayer:true},archivedAt:now,resumeTimer:false})),...shelf.archived]};
}
