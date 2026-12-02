import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createExtensionManager } from '../extensions.cjs';

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'orvlet-extension-test-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const source=path.join(root,'Publisher'), profile=path.join(root,'profile');
  await fs.mkdir(path.join(source,'_locales','en'),{recursive:true});
  await fs.writeFile(path.join(source,'_locales','en','messages.json'),JSON.stringify({label:{message:'Reading helper'}}));
  const key=Buffer.from('fixture deterministic public key');
  const manifest={manifest_version:3,name:'__MSG_label__',default_locale:'en',version:'1.2',key:key.toString('base64'),
    options_page:'options.html', permissions:['storage'],optional_permissions:['tabs'],host_permissions:['https://example.org/*'],
    content_scripts:[{matches:['https://example.org/*'],js:['reader.js']}]};
  await fs.writeFile(path.join(source,'manifest.json'),JSON.stringify(manifest));
  await fs.writeFile(path.join(source,'options.html'),'<p>Options</p>');
  await fs.writeFile(path.join(source,'reader.js'),'void 0');
  const engine={ enabled:[], optionsURL:'', async configure(rows) {this.enabled=rows;}, async open(url){this.optionsURL=url;} };
  const manager=()=>createExtensionManager(profile,{engine});
  const ext=manager(); await ext.start();
  return {root,source,profile,engine,manager,ext,manifest,key};
}

test('import reviews required and optional permissions; restart and toggles retain the installed identity and files',async t=>{
  const {source,engine,manager,ext,key}=await setup(t);
  const review=await ext.prepare(source);
  assert.deepEqual(review.permissions,['https://example.org/*','storage']);
  assert.deepEqual(review.optionalPermissions,['tabs']);
  assert.equal(review.name,'Reading helper');
  assert.equal(engine.enabled.length,0);
  await ext.install(review.token);
  const [installed]=await ext.list();
  assert.equal(installed.enabled,true);
  const [{directory,chromiumId}]=engine.enabled;
  const expected=createHash('sha256').update(key).digest('hex').slice(0,32)
    .replace(/[0-9a-f]/g,c=>String.fromCharCode(97+parseInt(c,16)));
  assert.equal(chromiumId,expected);
  await assert.rejects(ext.prepare(source),/already installed/);
  await fs.rm(source,{recursive:true});
  await ext.open(installed.id);
  assert.equal(engine.optionsURL,'chrome-extension://'+expected+'/options.html');
  await ext.enable(installed.id,false);
  const again=manager();await again.start();
  assert.deepEqual(engine.enabled,[]);
  assert.equal((await again.list())[0].enabled,false);
  await assert.rejects(again.open(installed.id),/no available/);
  await again.enable(installed.id,true);
  assert.equal(engine.enabled[0].directory,directory);
  assert.equal(await fs.readFile(path.join(directory,'reader.js'),'utf8'),'void 0');
  await again.remove(installed.id);
  assert.deepEqual(await again.list(),[]);
  await assert.rejects(fs.stat(directory),{code:'ENOENT'});
});

test('cancel, review-time tampering, failing activation and staged cleanup never register a partial package',async t=>{
  const {source,profile,engine,manager,ext}=await setup(t);
  let review=await ext.prepare(source);
  await ext.cancel(review.token);
  await assert.rejects(ext.install(review.token),/Review/);
  review=await ext.prepare(source);
  await fs.writeFile(path.join(profile,'BrowserExtensions','Staging',review.token,'options.html'),'<p>Different</p>');
  await assert.rejects(ext.install(review.token),/changed during review/);
  review=await ext.prepare(source);
  engine.configure=async rows=>{if(rows.length)throw Error('Browser runtime unavailable');engine.enabled=rows;};
  await assert.rejects(ext.install(review.token),/runtime unavailable/);
  assert.deepEqual(await ext.list(),[]);
  const afterRestart=manager();await afterRestart.start();
  assert.deepEqual(await fs.readdir(path.join(profile,'BrowserExtensions','Staging')),[]);
  assert.deepEqual(engine.enabled,[]);
});

test('unsafe package entries cannot enter the owned profile',async t=>{
  const {root,profile,source,ext,manifest}=await setup(t);
  await assert.rejects(ext.prepare(root),/outside Orvlet/);
  await fs.writeFile(path.join(source,'manifest.json'),JSON.stringify({...manifest,options_page:'../escape.html'}));
  const review=await ext.prepare(source);await ext.install(review.token);
  assert.equal((await ext.list())[0].hasOptions,false);
  // Creating a directory junction is supported on Windows without developer-mode symlink permissions.
  await fs.symlink(profile,path.join(source,'outside'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(ext.prepare(source),/links/);
});

test('an unreadable index preserves packages and prevents changes, while a runtime failure permits recovery',async t=>{
  const {source,engine,manager,ext,profile}=await setup(t);
  const {token}=await ext.prepare(source);
  await ext.install(token);
  const index=path.join(profile,'BrowserExtensions','installed.json');
  const previous=await fs.readFile(index,'utf8');
  const packageFile=path.join(engine.enabled[0].directory,'options.html');
  await fs.writeFile(index,'partial index');
  const restarted=manager();
  await assert.rejects(restarted.start(),/saved browser extensions/);
  await assert.rejects(restarted.prepare(source),/unavailable/);
  await assert.rejects(restarted.remove(token),/unavailable/);
  assert.equal(await fs.readFile(index,'utf8'),'partial index');
  assert.equal(await fs.readFile(packageFile,'utf8'),'<p>Options</p>');

  await fs.writeFile(index,previous);
  engine.configure=async rows=>{if(rows.length)throw Error('Failed to activate this extension');};
  await assert.rejects(restarted.start(),/Failed to activate/);
  assert.equal((await restarted.list())[0].enabled,true);
  await restarted.enable(token,false);
  await restarted.start();
  assert.equal((await restarted.list())[0].enabled,false);
  await restarted.remove(token);
  assert.deepEqual(await restarted.list(),[]);
});
