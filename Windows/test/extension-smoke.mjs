import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

export async function checkExtensions({app,page,profile,report,restart,submit,screenshot}) {
  const hits = new Map();
  const server = http.createServer((req,res) => {
    const { pathname } = new URL(req.url,'http://localhost');
    hits.set(pathname, (hits.get(pathname) || 0)+1);
    res.setHeader('Cache-Control','no-store');
    if (pathname.startsWith('/reading-')) {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.end('<main></main><script>if(typeof require==="function"||typeof globalThis.process?.versions?.node==="string"){document.querySelector("main").innerText="Unexpected Node access"}else{var req=new XMLHttpRequest();req.open("GET","/pl/_ajax/ablck.php",false);' +
        'try{req.send();document.querySelector("main").innerText=req.status===200?"Request reached fixture":"Request blocked"}' +
        'catch{document.querySelector("main").innerText="Request blocked"}}</script>');
    } else res.end('fixture');
  });
  await new Promise((resolve,reject) => {server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const origin = 'http://127.0.0.1:' + server.address().port;
  const publisher = path.join(path.dirname(profile),'extension-publisher');
  const fixture = { manifest_version:3,name:'Reading Shield',version:'1.2.0',
    permissions:['declarativeNetRequest'], optional_permissions:['storage'], host_permissions:['<all_urls>'],
    options_page:'options.html', declarative_net_request:{rule_resources:[{id:'quiet',enabled:true,path:'rules.json'}]} };
  await fs.mkdir(publisher,{recursive:true});
  await fs.writeFile(path.join(publisher,'manifest.json'),JSON.stringify(fixture));
  await fs.writeFile(path.join(publisher,'rules.json'),JSON.stringify([ {id:1, priority:1, action:{type:'block'},
    condition:{urlFilter:'/pl/_ajax/ablck.php',resourceTypes:['xmlhttprequest']}} ]));
  await fs.writeFile(path.join(publisher,'options.html'),'<h1>Reading Shield preferences</h1><script src="options.js"></script>');
  await fs.writeFile(path.join(publisher,'options.js'),'document.body.dataset.preferencesLoaded = "yes"');
  let attempt=0;
  const checks=[];
  const settings = async () => {
    const shell=page();
    if (await shell.locator('#settings').isHidden()) await shell.locator('#settings-open').click();
    await shell.getByRole('tab',{name:'General'}).click();
    const group=shell.locator('details').filter({has:shell.getByText('Browser extensions',{exact:true})}).last();
    if (!(await group.evaluate(el=>el.open))) await group.locator(':scope > summary').click();
    await group.getByRole('button',{name:'Install extension…'}).waitFor({timeout:10000});
    return group;
  };
  async function review(source) {
    const group=await settings();
    await app().evaluate(({dialog,app},{source,profile})=>{
      if (app.getPath('userData')!==profile) throw Error('Expected the temporary extension test profile.');
      const original=dialog.showOpenDialog;
      dialog.showOpenDialog=async (...args)=>{
        if (!args.at(-1)?.properties?.includes('openDirectory')) throw Error('Expected to pick an extension directory.');
        dialog.showOpenDialog=original;
        return {canceled:false,filePaths:[source]};
      };
    },{source,profile});
    await group.getByRole('button',{name:'Install extension…'}).click();
    await group.getByRole('button',{name:'Install',exact:true}).waitFor({timeout:90000});
    return group;
  }
  async function inspectOptions(row,group,publisherPage=false) {
    const id=await row.getAttribute('data-extension-id');
    const index=JSON.parse(await fs.readFile(path.join(profile,'BrowserExtensions','installed.json'),'utf8'));
    const entry=index.find(r=>r.id===id);
    const url='chrome-extension://'+entry.chromiumId+'/'+entry.options;
    // Observe the test process's existing private pipe. No debugging listener or renderer IPC is added to the app.
    await app().evaluate(({app},profile)=>{
      if(app.getPath('userData')!==profile) throw Error('Expected an isolated source browser.');
      const require=process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/main.cjs');
      const proto=require('./chromium-pipe.cjs').ChromiumPipe.prototype;
      const original=proto.send;
      proto.send=function(...args){
        proto.send=original;
        globalThis.extensionCheckPipe=this;
        return original.apply(this,args);
      };
    },profile);
    const opened=app().waitForEvent('window',{timeout:15000});
    await row.getByRole('button',{name:'Options'}).click();
    const panel=await opened;
    await group.locator(':scope > .fields:not([inert])').waitFor({timeout:24000});
    assert.equal(await group.locator(':scope > .message').innerText(),'');
    const state=await app().evaluate(async (_,{url,publisherPage})=>{
      const pipe=globalThis.extensionCheckPipe;
      delete globalThis.extensionCheckPipe;
      if (!pipe) throw Error('Extension settings did not open the source browser.');
      const infos=(await pipe.send('Target.getTargets')).targetInfos;
      const target=infos.find(t=>t.type==='page'&&t.url.split('#')[0]===url);
      if (!target) throw Error('The source browser did not display the installed extension’s options page.');
      const {sessionId}=await pipe.send('Target.attachToTarget',{targetId:target.targetId,flatten:true});
      try {
        const deadline=Date.now()+18000;
        let state;
        do {
          const result=await pipe.send('Runtime.evaluate',{expression:`({
            title: document.title, textLength: document.body?.innerText.length || 0,
            controls: document.querySelectorAll('button, input, select, [role="button"], a[href]').length,
            fixtureLoaded: document.body?.dataset.preferencesLoaded === "yes",
            node: typeof require === "function" || Boolean(globalThis.process?.versions?.node)
          })`,returnByValue:true},sessionId);
          state=result.result.value;
          if (state && (publisherPage ? state.textLength>40&&state.controls>0 : state.fixtureLoaded)) break;
          await new Promise(resolve=>setTimeout(resolve,150));
        } while(Date.now()<deadline);
        if (publisherPage && state?.controls) state.image=(await pipe.send('Page.captureScreenshot',{format:'png'},sessionId)).data;
        return state;
      } finally {await pipe.send('Target.detachFromTarget',{sessionId}).catch(()=>{});}
    },{url,publisherPage});
    assert.equal(state?.node,false,'Unpacked extension options must not receive Node access.');
    if (publisherPage) {
      assert.ok(state.textLength>40 && state.controls>0,'AdGuard options must render interactive settings. '+JSON.stringify({...state,image:undefined}));
      await fs.writeFile(path.join(report,'adguard-options.png'),Buffer.from(state.image,'base64'));
    } else assert.ok(state.fixtureLoaded,'The installed options page must execute its own packaged script.');
    await panel.getByRole('button',{name:'Back to settings',exact:true}).click();
    await row.getByRole('button',{name:'Options'}).waitFor();
  }
  async function probe(expected,timeout=9000) {
    if (await page().locator('#settings').isVisible()) await page().locator('#settings-back').click();
    const until=Date.now()+timeout;
    let observed;
    do {
      const url=origin+'/reading-'+(++attempt);
      const count=hits.get('/pl/_ajax/ablck.php')||0;
      await submit('Read this page '+url,35000);
      const card=await page().evaluate(async url=>(await window.orvlet.load()).find(t=>t.url===url),url);
      assert.equal(card?.receipt.status,'done',card?.receipt.text);
      observed=card.receipt.text;
      if (observed===expected) {
        assert.equal((hits.get('/pl/_ajax/ablck.php')||0)-count,expected==='Request blocked'?0:1);
        return;
      }
      await pause(300);
    } while (Date.now()<until);
    assert.equal(observed,expected);
  }

  try {
    await app().evaluate(({app}, {profile, origin}) => {
      if (app.getPath('userData') !== profile) throw Error('Expected the isolated extension profile.');
      const require = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/main.cjs');
      const proto = require('./native-page.cjs').NativePage.prototype;
      const original = proto.pageAction;
      proto.pageAction = function(...args) {
        if (this.getURL().startsWith(origin + '/reading-')) {
          proto.pageAction = original;
          globalThis.sourceBeforeExtension = this;
        }
        return original.apply(this,args);
      };
    }, {profile, origin});
    await probe('Request reached fixture');
    const existing = await app().evaluate(async () => {
      const source = globalThis.sourceBeforeExtension;
      const {result} = await source.send('Runtime.evaluate', {
        expression:'document.documentElement.dataset.orvletTestMarker = crypto.randomUUID()',returnByValue:true,
      });
      return {id:source.targetId, url:source.getURL(), marker:result.value};
    });
    assert.ok(existing.marker);
    let group=await review(publisher);
    await group.getByText('declarativeNetRequest',{exact:true}).waitFor();
    await group.getByText('Optional access',{exact:true}).waitFor();
    await group.getByRole('button',{name:'Cancel',exact:true}).click();
    group=await review(publisher);
    await group.getByRole('button',{name:'Install',exact:true}).click();
    let row=group.locator('[data-extension-id]').filter({hasText:'Reading Shield'});
    await row.waitFor({timeout:90000});
    const retained = await app().evaluate(async () => {
      const source = globalThis.sourceBeforeExtension;
      delete globalThis.sourceBeforeExtension;
      const {targetInfo} = await source.pipe.send('Target.getTargetInfo',{targetId:source.targetId});
      const {result} = await source.send('Runtime.evaluate', {
        expression:'document.documentElement.dataset.orvletTestMarker',returnByValue:true,
      });
      return {id:targetInfo.targetId,url:targetInfo.url,marker:result.value};
    });
    assert.deepEqual(retained,existing,'Installing the first extension must preserve the open document and its live state.');
    checks.push('Keep the original Chromium target and document state when installing the first extension');
    const id=await row.getAttribute('data-extension-id');
    await inspectOptions(row,group);
    await probe('Request blocked');
    await fs.rm(publisher,{recursive:true});
    await restart();
    group=await settings();
    row=group.locator('[data-extension-id="'+id+'"]');
    assert.ok(await row.getByRole('checkbox').isChecked());
    await probe('Request blocked');
    group=await settings();
    row=group.locator('[data-extension-id="'+id+'"]');
    await row.getByRole('checkbox').uncheck();
    await group.locator(':scope > .fields:not([inert])').waitFor();
    await probe('Request reached fixture');
    await restart();
    group=await settings();
    row=group.locator('[data-extension-id="'+id+'"]');
    assert.equal(await row.getByRole('checkbox').isChecked(),false);
    await row.getByRole('checkbox').check();
    await group.locator(':scope > .fields:not([inert])').waitFor();
    await probe('Request blocked');
    group=await settings();
    row=group.locator('[data-extension-id="'+id+'"]');
    await row.getByRole('button',{name:'Remove',exact:true}).click();
    await row.getByRole('button',{name:'Confirm removal'}).click();
    await row.waitFor({state:'detached'});
    await probe('Request reached fixture');
    checks.push('Install, review, open options, restart, disable, enable and remove a real MV3 network blocker');
    if (process.env.ORVLET_TEST_ADGUARD_DIR) {
      group=await review(path.resolve(process.env.ORVLET_TEST_ADGUARD_DIR));
      if (screenshot) await screenshot('extension-permissions');
      await group.getByRole('button',{name:'Install',exact:true}).click();
      row=group.locator('[data-extension-id]').filter({hasText:/AdGuard/i});
      await row.waitFor({timeout:90000});
      const name=await row.locator('label').innerText();
      await probe('Request blocked',35000);
      group=await settings();
      row=group.locator('[data-extension-id]').filter({hasText:/AdGuard/i});
      await inspectOptions(row,group,true);
      if (screenshot) await screenshot('extensions-adguard');
      else await page().screenshot({path:path.join(report,'extensions-adguard.png')});
      await row.getByRole('checkbox').uncheck();
      await group.locator(':scope > .fields:not([inert])').waitFor();
      await probe('Request reached fixture');
      checks.push('Imported publisher '+name.trim()+', opened options and verified enabled/disabled filtering on a local request');
    }
    return checks;
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
}
