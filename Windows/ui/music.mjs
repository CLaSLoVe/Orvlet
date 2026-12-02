import {button, icon, node} from './elements.mjs';

function clock(seconds) {
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const pad = n => String(n).padStart(2, '0');
  return (minutes >= 60 ? Math.floor(minutes / 60) + ':' + pad(minutes % 60) : minutes) + ':' + pad(total % 60);
}

function tool(label, symbol, handler) {
  const control = button('', 'music-tool', handler);
  control.title = label;
  control.setAttribute('aria-label', label);
  control.append(icon(symbol));
  return control;
}

function setSymbol(control, symbol) {
  const use = control.querySelector('use');
  const target = '#i-' + symbol;
  if (use.getAttribute('href') !== target) use.setAttribute('href', target);
}

export function musicCard(task, {control, change, state, source, error}) {
  const panel = node('section', 'detail music-player');
  const track = node('div', 'music-heading');
  const heading = node('strong', 'music-title', task.title);
  heading.title = task.title;
  const byline = button(task.url?.startsWith('orvlet-media:') ? 'Audio file' :
    task.url ? new URL(task.url).hostname.replace(/^www\./, '') : task.query || 'Player', 'music-source', source);
  byline.title = 'Open source';
  byline.setAttribute('aria-label', 'Open source');
  byline.append(icon('link'));
  track.append(heading, byline);

  const timeline = node('div', 'music-timeline');
  const position = node('input');
  position.type = 'range'; position.min = 0; position.step = 'any';
  position.setAttribute('aria-label', 'Playback position');
  const times = node('div', 'music-times'), elapsed = node('span'), duration = button('', 'music-time');
  const status = node('span', 'music-status');
  let remaining = false, current = {}, refreshing = false;
  times.append(elapsed, duration);
  timeline.append(position, times, status);
  function drawTime() {
    const seconds = Number(position.value) || 0;
    elapsed.textContent = clock(seconds);
    position.setAttribute('aria-valuetext', elapsed.textContent);
    position.style.setProperty('--progress', (100 * seconds / current.duration) + '%');
    duration.textContent = (remaining ? '−' : '') + clock(Math.max(0, remaining ? current.duration - seconds : current.duration) || 0);
    duration.setAttribute('aria-label', remaining ? 'Time remaining' : 'Total duration');
  }
  duration.onclick = () => { remaining = !remaining; drawTime(); };
  position.oninput = drawTime;
  position.onchange = () => act('seek', Number(position.value));

  const controls = node('div', 'music-controls');
  const repeat = tool('Repeat one', 'repeat-one', () => act('repeat'));
  const center = node('div', 'music-center');
  const prev = tool('Previous track', 'track-next', () => change('previous'));
  prev.classList.add('music-previous');
  const play = tool('Play', 'play', () => act('toggle'));
  play.classList.add('music-play');
  const next = tool('Next track', 'track-next', () => change('next'));
  const volume = tool('Volume', 'speaker');
  const volumeBox = node('div', 'music-volume');
  volumeBox.popover = 'auto';
  volume.popoverTargetElement = volumeBox;
  const mute = tool('Mute', 'speaker', () => act('toggleMute'));
  const gain = node('input');
  gain.type = 'range'; gain.min = 0; gain.max = 1; gain.step = .01;
  gain.setAttribute('aria-label', 'Music volume');
  gain.oninput = () => gain.style.setProperty('--progress', (100 * gain.value) + '%');
  gain.onchange = () => act('volume', Number(gain.value));
  volumeBox.append(mute, gain);
  center.append(prev, play, next);
  controls.append(repeat, center, volume, volumeBox);
  panel.append(track, timeline, controls);

  const queue = task.musicQueue;
  prev.hidden = next.hidden = !queue;
  if (queue) {
    prev.disabled = !queue.previous.length;
    next.disabled = !queue.upcoming.length;
    const list = node('details', 'music-queue'), summary = node('summary');
    summary.append(icon('up-next'), node('span', '', 'Up next'));
    if (queue.upcoming.length) summary.append(node('span', 'queue-count', queue.upcoming.length));
    summary.append(icon('chevron-down'));
    const tracks = node('div', 'queue-tracks');
    list.append(summary, tracks);
    if (!queue.upcoming.length) tracks.append(node('span', 'queue-empty', 'Nothing queued yet'));
    for (const [index, track] of queue.upcoming.entries()) {
      const row = node('div', 'queue-track');
      row.draggable = true;
      row.ondragstart = e => {e.stopPropagation(); e.dataTransfer.setData('text/orvlet-queue', task.id + ':' + index);};
      row.ondragover = e => {if (e.dataTransfer.types.includes('text/orvlet-queue')) {e.preventDefault(); e.stopPropagation();}};
      row.ondrop = e => {
        const [id, from] = e.dataTransfer.getData('text/orvlet-queue').split(':');
        if (id === task.id) {e.preventDefault(); e.stopPropagation(); change('move', Number(from), index);}
      };
      const select = button(track.title, 'queue-title', () => change('next', index));
      select.title = track.title;
      const remove = button('×', 'music-tool', () => change('remove', index));
      remove.setAttribute('aria-label', 'Remove ' + track.title);
      row.append(select, remove);
      tracks.append(row);
    }
    panel.append(list);
  }

  function render(value) {
    current = value || {};
    const label = current.playing ? 'Pause' : 'Play';
    setSymbol(play, current.playing ? 'pause' : 'play');
    play.title = label;
    play.setAttribute('aria-label', label);
    const seekable = Number.isFinite(current.duration) && current.duration > 0;
    position.hidden = times.hidden = !seekable;
    status.hidden = seekable;
    status.textContent = current.live ? 'Live' : current.ready ? 'Playback' : '';
    if (seekable && !position.matches(':active')) {
      position.max = current.duration; position.value = current.position || 0; drawTime();
    }
    repeat.disabled = !seekable;
    repeat.setAttribute('aria-pressed', String(Boolean(current.loop)));
    volume.disabled = !current.ready;
    const speaker = current.muted || current.volume === 0 ? 'speaker-muted' : 'speaker';
    setSymbol(volume, speaker);
    setSymbol(mute, speaker);
    mute.title = current.muted ? 'Unmute' : 'Mute';
    mute.setAttribute('aria-label', mute.title);
    if (!gain.matches(':active')) {
      gain.value = current.volume ?? 1;
      gain.style.setProperty('--progress', (100 * gain.value) + '%');
    }
  }
  async function act(action, value) {
    try {const result = await control(action, value); if (result) render(result);} catch (e) {error(e);}
  }
  async function update() {
    if (!panel.isConnected) {clearInterval(timer); return;}
    if (refreshing) return;
    refreshing = true;
    try {render(await state());} catch {} finally {refreshing = false;}
  }
  render({});
  const timer = setInterval(update, 900);
  queueMicrotask(update);
  return panel;
}
