// Runs inside the source document's isolated world in either Chromium host.
async function controlPlayer({action, value, settings}) {
  const elements = Array.from(document.querySelectorAll('video,audio'));
  const active = elements.find(el => !el.paused && !el.ended);
  const player = active || elements.find(el => el.currentSrc || el.src);
  const search = /(?:^|\.)youtube\.com$/i.test(location.hostname) && location.pathname === '/results';
  if (action === 'pause' || (action === 'toggle' && active)) {
    for (const el of elements) el.pause();
  } else if (!player || search) return {playing:false, ready:false, needsSelection:['play','toggle'].includes(action)};
  else if (action === 'play' || action === 'toggle') {
    if (settings) {
      if (Number.isFinite(settings.volume)) player.volume = Math.max(0,Math.min(1,settings.volume));
      if (typeof settings.muted === 'boolean') player.muted = settings.muted;
      if (typeof settings.loop === 'boolean') player.loop = settings.loop;
    }
    let timeout;
    try {
      if (player.ended) player.currentTime = 0;
      await Promise.race([player.play(),new Promise((_,reject)=>{ timeout=setTimeout(reject,7000); })]);
    } catch { player.pause(); return {playing:false,ready:true,needsSelection:true}; }
    finally { clearTimeout(timeout); }
  } else if (action === 'seek' && Number.isFinite(value) && Number.isFinite(player.duration)) {
    player.currentTime = Math.min(player.duration,Math.max(0,value));
  } else if (action === 'volume' && Number.isFinite(value)) {
    player.volume = Math.max(0,Math.min(1,value));
  } else if (action === 'toggleMute') player.muted = !player.muted;
  else if (action === 'repeat') player.loop = !player.loop;
  return {playing:!!player && !player.paused && !player.ended,ready:!!player,ended:!!player?.ended,
    duration:Number.isFinite(player?.duration) ? player.duration : 0, position:player?.currentTime || 0,
    volume:player?.volume ?? 1, muted:!!player?.muted, loop:!!player?.loop,
    title:document.title.replace(/\s+- YouTube$/,'').slice(0,100),url:location.href};
}

function musicCandidates() {
  if (location.hostname !== 'www.youtube.com' || location.pathname !== '/results') return [];
  const seen = new Set(), tracks = [];
  for (const link of document.querySelectorAll('a#video-title[href], a.yt-lockup-view-model__title[href]')) {
    const url = new URL(link.href);
    const id = url.searchParams.get('v');
    const title = (link.title || link.textContent || '').trim().slice(0,100);
    if (url.origin !== location.origin || url.pathname !== '/watch' || !/^[a-zA-Z0-9_-]{11}$/.test(id || '') || !title || seen.has(id)) continue;
    seen.add(id);
    tracks.push({url:'https://www.youtube.com/watch?v='+id,title});
    if (tracks.length === 12) break;
  }
  return tracks;
}
module.exports = {controlPlayer,musicCandidates};
