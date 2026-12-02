const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

function silence() {
  const samples = 8000 * 12;
  const wav = Buffer.alloc(44 + 2 * samples);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(2 * samples, 40);
  return wav;
}

async function checkMedia({ electron, profile, owner, createMediaHost = require('../media.cjs').createMediaHost }) {
  // Keep every source hidden even if a failing control falls back to user selection.
  const windows = [];
  function HiddenWindow(options) {
    const win = new electron.BrowserWindow({ ...options, show: false, paintWhenInitiallyHidden: true });
    win.showInactive = () => {};
    windows.push(win);
    return win;
  }
  const file = path.join(profile, 'test-audio.wav');
  const audio = silence();
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(file, audio);
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Test source</title><audio controls src="data:audio/wav;base64,' +
      audio.toString('base64') + '"></audio>');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const events = [];
  const options = {
    electron: { BrowserWindow: HiddenWindow, session: electron.session, screen: electron.screen,
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [file] }) } },
    owner, profile, emit: event => events.push(event),
  };
  const remote = { id: 'test-remote', title: 'Live fixture', kind: 'music',
    url: 'http://127.0.0.1:' + server.address().port };
  let host = createMediaHost(options);
  try {
    const selection = await host.chooseMedia();
    assert.match(selection.url, /^orvlet-media:/);
    assert.equal(selection.title, 'test-audio');
    const local = { ...selection, id: 'test-local', kind: 'music' };
    const record = { id: 'test-note', title: 'Notes', kind: 'note', prompt: 'Remember <title> on Friday.' };
    const link = { id: 'test-link', kind: 'link', title: 'A page', url: remote.url + '/first' };
    host.close();
    host = createMediaHost(options);
    host.reconcile([local, remote, record, link]);
    await host.openSource({ id: record.id, prompt: 'Unauthoritative text' });
    const original = windows.at(-1);
    assert.deepEqual(await original.webContents.executeJavaScript(
      '[document.querySelector("h1").textContent, document.querySelector("p").textContent]'), [record.title, record.prompt]);
    await host.openSource(record);
    assert.equal(original, windows.at(-1));
    await host.openSource(link);
    assert.equal(windows.at(-1).webContents.getURL(), link.url);
    const edited = { ...link, url: remote.url + '/second' };
    host.reconcile([local, remote, record, edited]);
    await host.openSource({ id: link.id });
    assert.equal(windows.at(-1).webContents.getURL(), edited.url);
    assert.equal((await host.media({ id: local.id, action: 'play' })).playing, true);
    const player = windows.at(-1);
    const time = () => player.webContents.executeJavaScript('document.querySelector("audio").currentTime');
    const first = await time();
    for (let attempt = 0; attempt < 40 && await time() <= first; attempt++) await delay(50);
    assert.ok(await time() > first, 'the restored, selected file advances during playback');
    await host.openSource(local);
    assert.equal(windows.at(-1), player, 'opening the original preserves the playing element');
    player.close();
    assert.equal(player.isDestroyed(), false, 'closing the source retains its player');
    assert.equal((await host.media({ id: local.id, action: 'pause' })).playing, false);
    assert.ok(await player.webContents.executeJavaScript('document.querySelector("audio").paused'));
    const paused = await time();
    await delay(150);
    assert.equal(await time(), paused);
    const seek=await host.media({id:local.id,action:'seek',value:3});
    assert.ok(Math.abs(seek.position-3)<0.2);
    assert.equal((await host.media({id:local.id,action:'volume',value:.24})).volume,.24);
    assert.equal((await host.media({id:local.id,action:'toggleMute'})).muted,true);
    assert.equal((await host.media({id:local.id,action:'repeat'})).loop,true);
    await host.media({id:local.id,action:'play'});
    await host.media({id:remote.id,action:'play'});
    assert.equal((await host.media({id:local.id,action:'state'})).playing,false,'Only the newly selected source can keep playing');
    await host.media({id:remote.id,action:'pause'});
    host.reconcile([remote]);
    assert.equal(player.isDestroyed(), true);
    assert.equal(original.isDestroyed(), true);

    assert.equal((await host.media({ id: remote.id, action: 'play' })).playing, true);
    const web = windows.at(-1).webContents;
    assert.notEqual(web.session, owner().webContents.session);
    assert.equal(await web.executeJavaScript('typeof require'), 'undefined');
    assert.equal(await web.executeJavaScript('typeof window.orvlet'), 'undefined');
    assert.equal(await web.executeJavaScript('window.open("about:blank") === null'), true);
    const originalURL = web.getURL();
    await web.executeJavaScript('location.href = "file:///"; void 0');
    await delay(150);
    assert.equal(web.getURL(), originalURL);
    assert.ok(events.some(event => event.id === remote.id && event.playing && event.url === originalURL));
    host.reconcile([{ ...remote, url: originalURL, title: 'Test source' }]);
    await host.openSource({ id: remote.id });
    assert.equal(windows.at(-1).webContents, web, 'saving the source selected by the player preserves playback');
    assert.equal((await host.media({ id: remote.id, action: 'stop' })).playing, false);
    for (let attempt = 0; attempt < 40 && !web.isDestroyed(); attempt++) await delay(50);
    assert.ok(web.isDestroyed());
    return 'Original record, selected audio restore, seek, repeat, volume, mute, exclusive playback handoff, source reuse and card removal';
  } finally {
    host.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

module.exports = { checkMedia };
