const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: pause } = require('node:timers/promises');
const { promisify } = require('node:util');

async function until(read, description) {
  const deadline = Date.now() + 12000;
  do {
    if (await read()) return;
    await pause(75);
  } while (Date.now() < deadline);
  throw Error('Timed out waiting for ' + description);
}

// Enumerate descendants of our own hidden test window, including cross-process
// children. An adjacent or floating Chrome window cannot satisfy this check.
const inspectWindow = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class BrowserChild {
    delegate bool Visit(IntPtr h, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr owner, Visit visit, IntPtr param);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder name, int len);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    public static long Find(IntPtr owner, uint expected) {
        long result = 0;
        EnumChildWindows(owner, delegate(IntPtr h, IntPtr p) {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            var cls = new StringBuilder(256);
            GetClassName(h, cls, cls.Capacity);
            if (pid == expected && cls.ToString() == "Chrome_WidgetWin_1" && !IsWindowVisible(h)) {
                result = h.ToInt64();
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return result;
    }
}
'@
[BrowserChild]::Find([IntPtr]::new([long]$env:ORVLET_TEST_HWND),[uint32]$env:ORVLET_TEST_PID)
`;

async function checkWindowsSourceHost({ electron, executable, folder, url }) {
  const { BrowserWindow, app } = electron;
  const { ChromiumPipe } = require(path.join(app.getAppPath(), 'chromium-pipe.cjs'));
  const marker = 'Orvlet-' + randomUUID();
  const parent = new BrowserWindow({ show: false, frame:false, useContentSize: true, width: 320, height: 24,
    autoHideMenuBar: true, webPreferences: { sandbox: true, nodeIntegration: false,
      preload:path.join(app.getAppPath(),'source/panel-preload.cjs') } });
  parent.removeMenu();
  await parent.loadFile(path.join(app.getAppPath(),'source/panel.html'));
  const toolbarHeight = await parent.webContents.executeJavaScript('document.querySelector("form").getBoundingClientRect().bottom');
  assert.equal(toolbarHeight,52);
  assert.ok(parent.getContentBounds().height <= toolbarHeight, 'No source viewport should fit before the panel opens');
  const owner = parent.getNativeWindowHandle().readBigUInt64LE().toString();
  const pipe = new ChromiumPipe(executable, ['--user-data-dir=' + folder, '--remote-debugging-pipe',
    '--no-startup-window', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--mute-audio',
    '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']);
  let helper, exited;
  try {
    const bootstrap = 'data:text/html,' + encodeURIComponent('<title>' + marker + '</title>');
    const { targetId } = await pipe.send('Target.createTarget', {
      url: bootstrap, newWindow: true, background: true, windowState: 'minimized',
    });
    const { sessionId } = await pipe.send('Target.attachToTarget', { targetId, flatten: true });
    const evaluate = async expression => (await pipe.send('Runtime.evaluate', {
      expression, returnByValue: true,
    }, sessionId)).result.value;
    await until(async () => await evaluate('document.title') === marker, 'marker document');
    helper = spawn(path.join(app.getAppPath(), 'source-host.exe'),
      [owner, String(pipe.child.pid), marker, String(toolbarHeight)], { windowsHide: true, stdio: ['pipe','pipe','pipe'] });
    const lines = createInterface({ input: helper.stdout });
    let errors = '';
    helper.stderr.on('data', data => { errors += data; });
    exited = once(helper, 'close');
    const {measureViewport} = require(path.join(app.getAppPath(),'embed-source.cjs'));
    const readPage = {send:(method,params) => pipe.send(method,params,sessionId)};
    const ready = new Promise(resolve => lines.on('line', line => {
      if (line === 'MEASURE') void measureViewport(readPage,helper.stdin);
      if (line === 'ATTACHED') resolve(line);
    }));
    const signal = AbortSignal.timeout(20000);
    {
      const response = await Promise.race([
        ready,
        new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true})),
        exited.then(([code]) => { throw Error('Source host exited ' + code + ': ' + errors); }),
      ]);
      assert.equal(response, 'ATTACHED');
    }

    // A collapsed hidden owner has no room below its toolbar. The
    // player can navigate and run before the user opens or sizes the panel.
    const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const { stdout } = await promisify(execFile)(powershell,
      ['-NoProfile', '-NonInteractive', '-Command', inspectWindow], { windowsHide: true, timeout: 15000,
        env: { ...process.env, ORVLET_TEST_HWND: owner, ORVLET_TEST_PID: String(pipe.child.pid) } });
    assert.match(stdout.trim(), /^[1-9]\d*$/, 'Chromium must be a descendant of the hidden Orvlet panel');

    await pipe.send('Page.navigate', { url }, sessionId);
    await until(async () => await evaluate('document.querySelector("button")?.textContent') === 'Show details', 'the fixture page');
    for (const [width, height] of [[320, 220], [716, 509], [470, 355]]) {
      parent.setContentSize(width, height);
      await until(async () => {
        const viewport = await evaluate('[innerWidth,innerHeight]');
        return viewport && Math.abs(viewport[0] - width) <= 2 && Math.abs(viewport[1] - (height - toolbarHeight)) <= 2;
      }, 'Chromium to fill the resized panel below the toolbar');
      assert.equal(helper.exitCode, null);
      assert.equal(parent.isVisible(), false);
    }
    assert.equal((await pipe.send('Target.getTargetInfo', { targetId })).targetInfo.url, url);
    return 'Windows embedded Chromium navigates while its hidden panel has no web viewport, then fits three sizes including 320 DIPs';
  } finally {
    if (helper) {
      helper.stdin.end();
      const timer = setTimeout(() => helper.kill(), 3500);
      try { await exited?.catch(() => {}); } finally { clearTimeout(timer); }
    }
    await pipe.stop();
    parent.destroy();
  }
}

module.exports = { checkWindowsSourceHost };
