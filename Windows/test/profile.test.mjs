import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openProfile } from '../profile.cjs';
import { normalizeEndpoint } from '../model.mjs';
import { createTask, validateTask } from '../core.mjs';

test('invalid writes preserve the previous cards; corrupt profiles surface a visible load error', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orvlet-cards-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const profile = openProfile(dir, { validateTask, normalizeEndpoint });
  const card = createTask({ kind: 'note', text: 'Collect parcel' }, 'Note: collect parcel');
  profile.save([card]);
  assert.throws(() => profile.save([card, card]));
  assert.deepEqual(profile.load(), [card]);
  fs.writeFileSync(path.join(dir, 'cards.json'), '{');
  assert.throws(() => profile.load(), /Could not read cards.json/);
  assert.equal(fs.readFileSync(path.join(dir, 'cards.json'), 'utf8'), '{');
});

test('settings return only key presence and never reuse a key at a new destination', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orvlet-settings-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async key => { assert.equal(key, 'fixture-value'); return Buffer.from([32, 91]); },
    decryptStringAsync: async bytes => { assert.deepEqual(bytes, Buffer.from([32, 91])); return { result: 'fixture-value' }; },
  };
  const profile = openProfile(dir, { validateTask, normalizeEndpoint, safeStorage });
  const config = { endpoint: 'https://example.org/v1', model: 'test', key: 'fixture-value' };
  await profile.saveSettings(config);
  assert.deepEqual(profile.settings(), { endpoint: config.endpoint, model: config.model,
    hasKey: true, decisionsEnabled: true, hasDecisionKey: false });
  assert.ok(!fs.readFileSync(path.join(dir, 'model.json'), 'utf8').includes(config.key));
  await profile.saveSettings({ ...config, model: 'second', key: '' });
  assert.equal((await profile.forRequest()).key, config.key);
  await profile.saveSettings({ ...config, endpoint: 'https://example.net/v1', key: '' });
  assert.equal(profile.settings().hasKey, false);
  assert.equal((await profile.forRequest()).key, '');
});

test('Decisions uses its own encrypted slot and can only inherit a main key on the exact official origin', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orvlet-routing-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const secrets = ['model-fixture', 'decision-fixture'];
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async value => Buffer.from([secrets.indexOf(value) + 1]),
    decryptStringAsync: async bytes => ({ result: secrets[bytes[0] - 1] }),
  };
  const open = () => openProfile(dir, { validateTask, normalizeEndpoint, safeStorage: storage });
  const profile = open();
  const settings = { endpoint: 'https://api.openai.com/v1', model: 'fixture', key: secrets[0] };
  await profile.saveSettings(settings);
  assert.equal(await profile.forDecisions(), secrets[0]);
  for (const endpoint of ['https://api.openai.com.example.org/v1','https://api.openai.com:8443/v1','http://127.0.0.1:9000/v1']) {
    await profile.saveSettings({ ...settings, endpoint });
    assert.equal((await profile.forRequest()).key, secrets[0]);
    assert.equal(await profile.forDecisions(), '');
  }
  const gateway = { endpoint: 'https://example.org/v1', model: settings.model, key: secrets[0] };
  await profile.saveSettings({ ...gateway, decisionKey: secrets[1] });
  const reopened = open();
  assert.equal(await reopened.forDecisions(), secrets[1]);
  assert.equal((await reopened.forRequest()).key, secrets[0]);
  assert.equal(reopened.settings().hasDecisionKey, true);
  for (const secret of secrets) assert.ok(!fs.readFileSync(path.join(dir, 'model.json'), 'utf8').includes(secret));
  await reopened.saveSettings({ ...settings, key: '', decisionsEnabled: false });
  assert.equal(await reopened.forDecisions(), '');
  assert.equal((await reopened.forRequest()).key, '');
  await reopened.saveSettings({ ...settings, decisionsEnabled: true, clearDecisionKey: true });
  assert.equal(reopened.settings().hasDecisionKey, false);
  assert.equal(await reopened.forDecisions(), secrets[0]);
});

test('saved connections retain credentials only for the same destination when previewed or switched',async t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'orvlet-connections-'));
  t.after(()=>fs.rmSync(folder,{force:true,recursive:true}));
  const profile=openProfile(folder,{normalizeEndpoint,validateTask,safeStorage:{
    isAsyncEncryptionAvailable:async()=>true,encryptStringAsync:async v=>Buffer.from(v),
    decryptStringAsync:async v=>({result:v.toString()})}});
  const first={endpoint:'https://one.example.org/v1',model:'first',key:'test-value'};
  await profile.saveSettings({...first,headers:'{"X-Test":"private-value"}'});
  await profile.saveSettings({connectionId:'new',connectionName:'Second',endpoint:'https://two.example.org/v1',model:'new',key:''});
  const {items,active}=profile.connections();
  assert.equal(items.length,2);
  assert.equal(items.find(c=>c.id===active).hasHeaders,false);
  assert.ok(!JSON.stringify(items).includes('private-value'));
  async function preview(endpoint) {
    let observed;
    await profile.testConnection({id:'legacy',endpoint,model:'first',key:''},async draft=>{
      observed=draft;return {connected:true};
    });
    return observed;
  }
  assert.deepEqual((await preview(first.endpoint)).headers,{'X-Test':'private-value'});
  assert.deepEqual((await preview('https://two.example.org/v1')).headers,{});
  assert.equal((await preview('https://two.example.org/v1')).key,'');
  await profile.saveSettings({...first,connectionId:'legacy',key:''});
  assert.equal((await profile.forRequest()).key,first.key);
  profile.removeConnection(active);
  assert.equal(profile.connections().items.length,1);
});
