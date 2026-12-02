const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');

// A minimized or occluded Chromium tab may temporarily park its accessibility
// HWND outside its top-level window. Measure the same target through its own
// isolated world, including scrollbars and the host monitor's scale.
async function measureViewport(page, input) {
  let width = 0, height = 0;
  try {
    const {frameTree} = await page.send('Page.getFrameTree');
    const {executionContextId} = await page.send('Page.createIsolatedWorld',{
      frameId:frameTree.frame.id,worldName:'OrvletViewport',
    });
    const {result} = await page.send('Runtime.evaluate',{contextId:executionContextId,returnByValue:true,
      expression:'[Math.round(window.innerWidth*devicePixelRatio), Math.round(window.innerHeight*devicePixelRatio)]'});
    if (Array.isArray(result.value) && result.value.length === 2 && result.value.every(v => Number.isSafeInteger(v) && v > 0)) {
      [width,height] = result.value;
    }
  } catch {}
  if (!input.destroyed && !input.writableEnded) input.write('VIEWPORT ' + width + ' ' + height + '\n');
}

// Attach only a blank page created by this app. Its one-use title and Chromium
// process ID identify the native window before any website can control its title.
async function embedSource(panel, page, marker) {
  const title = 'Orvlet-' + marker;
  const response = await page.send('Runtime.evaluate', {
    expression: 'document.title = ' + JSON.stringify(title), returnByValue: true,
  });
  if (response.result?.value !== title) throw Error('Could not identify the embedded page.');
  const parent = panel.win.getNativeWindowHandle().readBigUInt64LE().toString();
  const helper = spawn(path.join(__dirname, 'source-host.exe'),
    [parent, String(page.pipe.child.pid), title, String(panel.chromeHeight)], {windowsHide:true, stdio:['pipe','pipe','pipe']});
  const lines = createInterface({input: helper.stdout});
  let reason = '', attached = false;
  helper.stderr.on('data', buf => { reason = (reason + buf).slice(-1500); });
  helper.stdin.on('error', () => {});
  const stop = () => helper.stdin.end();
  page.once('destroyed', stop);
  panel.win.once('closed', stop);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      stop();
      reject(Error('Timed out attaching the embedded browser.'));
    }, 20000);
    helper.once('error', error => { clearTimeout(timeout); reject(error); });
    helper.once('close', () => {
      clearTimeout(timeout);
      page.off('destroyed', stop);
      panel.win.off('closed', stop);
      if (!attached) reject(Error(reason.trim() || 'Could not attach the embedded browser.'));
      else if (!page.isDestroyed()) {
        page.pipe.send('Target.closeTarget',{targetId:page.targetId}).catch(()=>{});
        page.dispose();
      }
    });
    lines.on('line', line => {
      if (line === 'MEASURE') void measureViewport(page,helper.stdin);
      if (line === 'ATTACHED') { clearTimeout(timeout); attached = true; resolve(); }
      if (line === 'FOCUS_ADDRESS') page.emit('focus-address');
    });
  });
}
module.exports = { embedSource, measureViewport };
