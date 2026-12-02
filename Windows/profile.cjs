const fs = require('node:fs');
const transport = require('./model-options.cjs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {migrateMusicShelf}=require('./music-queue.mjs');
const { remainingMs, uniqueTitle } = require('./core.mjs');

function readJSON(file, initial) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return initial;
    throw new Error(`Could not read ${path.basename(file)}. Your saved file is still in place.`);
  }
}

function writeJSON(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function openProfile(folder, { validateTask, normalizeEndpoint, safeStorage, preferences }) {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const taskFile = path.join(folder, 'cards.json');
  const modelFile = path.join(folder, 'model.json');
  const defaults = { endpoint: '', model: '', encryptedKey: '' };

  function modelSettings() {
    const settings = readJSON(modelFile, defaults);
    if (!settings || !['endpoint', 'model', 'encryptedKey'].every(key => typeof settings[key] === 'string')) {
      throw new Error('Could not read model settings.');
    }
    return settings;
  }

  function connections(config) {
    return config.connections || [{ id:'legacy', name:config.model || 'Main model',
      endpoint:config.endpoint, model:config.model, encryptedKey:config.encryptedKey, protocol:'auto' }];
  }
  function publicConnection({encryptedKey, encryptedHeaders, ...connection}) {
    return {...connection,hasKey:Boolean(encryptedKey),hasHeaders:Boolean(encryptedHeaders)};
  }
  function checkTasks(tasks) {
    if (!Array.isArray(tasks) || !tasks.every(validateTask) || new Set(tasks.map(t => t.id)).size !== tasks.length) {
      throw new Error('Could not read the saved cards.');
    }
    return tasks;
  }

  function readShelf() {
    const saved = readJSON(taskFile, []);
    // Previous releases persisted just the active card array.
    if (Array.isArray(saved)) return { version: 2, active: checkTasks(saved), archived: [] };
    if (saved?.version !== 2 || !Array.isArray(saved.active) || !Array.isArray(saved.archived)
        || !saved.archived.every(row => Number.isSafeInteger(row?.archivedAt)
          && row.archivedAt >= 0 && row.archivedAt <= 8.64e15 && typeof row.resumeTimer === 'boolean')) {
      throw new Error('Could not read the saved task archive.');
    }
    checkTasks([...saved.active, ...saved.archived.map(row => row.task)]);
    return saved;
  }

  const oldShelf=readShelf(), migrated=migrateMusicShelf(oldShelf);
  if(migrated!==oldShelf)writeJSON(taskFile,migrated);

  async function encrypt(key) {
    if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Windows credential encryption is unavailable.');
    return (await safeStorage.encryptStringAsync(key)).toString('base64');
  }

  async function decrypt(encrypted) {
    if (!encrypted) return '';
    try { return (await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'))).result; }
    catch { throw new Error('Enter your API key again in Settings.'); }
  }

  return {
    load: () => readShelf().active,
    save(tasks) {
      const shelf = readShelf();
      if (!Array.isArray(tasks)) throw new Error('Could not read the saved cards.');
      checkTasks([...tasks, ...shelf.archived.map(row => row.task)]);
      writeJSON(taskFile, { ...shelf, active: tasks });
    },
    archived: () => readShelf().archived,
    archive(id) {
      const shelf = readShelf();
      const index = shelf.active.findIndex(task => task.id === id);
      if (index < 0) {
        const existing = shelf.archived.find(row => row.task.id === id);
        if (existing) return existing.task;
        throw new Error('This task no longer exists.');
      }
      const [task] = shelf.active.splice(index, 1);
      const archivedAt = Date.now();
      const resumeTimer = task.kind === 'timer' && task.deadline !== null && task.deadline > archivedAt;
      if (task.kind === 'timer') {
        task.remainingMs = remainingMs(task, archivedAt);
        task.deadline = null;
      }
      shelf.archived.unshift({ task, archivedAt, resumeTimer });
      writeJSON(taskFile, shelf);
      return task;
    },
    restore(id) {
      const shelf = readShelf();
      const index = shelf.archived.findIndex(row => row.task.id === id);
      if (index < 0) {
        const existing = shelf.active.find(task => task.id === id);
        if (existing) return existing;
        throw new Error('This archived task no longer exists.');
      }
      const [{ task, resumeTimer }] = shelf.archived.splice(index, 1);
      if (task.kind === 'timer' && resumeTimer && task.remainingMs > 0) task.deadline = Date.now() + task.remainingMs;
      if (shelf.active.some(other => other.title.toLowerCase() === task.title.toLowerCase())) {
        task.title = uniqueTitle(task.title, shelf.active);
      }
      shelf.active.unshift(task);
      writeJSON(taskFile, shelf);
      return task;
    },
    settings() {
      const { endpoint, model, encryptedKey, decisionsEnabled = true, decisionKey } = modelSettings();
      return { endpoint, model, hasKey: Boolean(encryptedKey), decisionsEnabled, hasDecisionKey: Boolean(decisionKey) };
    },
    connections() {
      const config = modelSettings();
      return {active:config.activeId || 'legacy', items:connections(config).map(publicConnection)};
    },
    removeConnection(id) {
      const config = modelSettings();
      if (id === (config.activeId || 'legacy')) throw Error('Save another connection before removing this one.');
      writeJSON(modelFile,{...config,connections:connections(config).filter(row=>row.id!==id)});
    },
    async testConnection({id,endpoint,model,key,protocol='auto',options:raw,headers:incoming,clearHeaders},ask) {
      const options=transport.options(raw);
      const destination=normalizeEndpoint(endpoint,protocol,options);
      const row=connections(modelSettings()).find(c=>c.id===id);
      const reuse=row?.endpoint && normalizeEndpoint(row.endpoint,row.protocol,row.options)===destination;
      const headers=incoming?transport.headers(incoming):reuse && !clearHeaders && row.encryptedHeaders?JSON.parse(await decrypt(row.encryptedHeaders)):{};
      const result=await ask({endpoint,model,protocol,options,headers,key:key || (reuse ? await decrypt(row.encryptedKey) : '')},
        'Reply with the JSON object {"connected":true}.','Connection test');
      if (result?.connected!==true) throw Error('The model did not return the expected response.');
    },
    async saveSettings({ endpoint, model, key, decisionsEnabled, decisionKey, clearDecisionKey, connectionId, connectionName, protocol='auto', ultrafast=false, options:raw, headers:incoming, clearHeaders }) {
      const options=transport.options(raw);
      if (![endpoint, model, key].every(v => typeof v === 'string')) throw new Error('Invalid model settings.');
      if (!['auto','chat','responses','messages'].includes(protocol)) throw new Error('Choose a supported API protocol.');
      endpoint = endpoint.trim();
      model = model.trim();
      const old = modelSettings(), items = connections(old);
      const id = connectionId === 'new' ? randomUUID() : connectionId || old.activeId || 'legacy';
      const previous = items.find(c=>c.id===id);
      if (!previous && connectionId!=='new') throw Error('This connection no longer exists.');
      let encryptedKey = '', encryptedHeaders='';
      if (endpoint || model || key) {
        const destination = normalizeEndpoint(endpoint,protocol,options);
        if (!model || model.length > 200) throw new Error('Enter a model ID.');
        if (previous?.endpoint && normalizeEndpoint(previous.endpoint,previous.protocol,previous.options) === destination) {
          encryptedKey=previous.encryptedKey;
          if (!clearHeaders) encryptedHeaders=previous.encryptedHeaders||'';
        }
        if (incoming) encryptedHeaders=await encrypt(JSON.stringify(transport.headers(incoming)));
        if (key) encryptedKey = await encrypt(key);
      }
      const savedDecisionKey = decisionKey ? await encrypt(decisionKey) : clearDecisionKey ? '' : old.decisionKey || '';
      const name=String(connectionName||previous?.name||model||'Main model').trim().slice(0,100);
      const row={id,name,endpoint,model,protocol,ultrafast:Boolean(ultrafast),options,encryptedHeaders,encryptedKey};
      writeJSON(modelFile, {endpoint, model, encryptedKey, protocol, ultrafast:row.ultrafast,activeId:id,
        connections:previous ? items.map(c=>c.id===id?row:c) : [...items,row],
        decisionKey:savedDecisionKey,decisionsEnabled:decisionsEnabled ?? old.decisionsEnabled ?? true});
    },
    async forDecisions() {
      const config = modelSettings();
      if (config.decisionsEnabled === false) return '';
      if (config.decisionKey) return decrypt(config.decisionKey);
      if (config.endpoint && new URL(config.endpoint).origin === 'https://api.openai.com') return decrypt(config.encryptedKey);
      return '';
    },
    async forRequest() {
      const config=modelSettings();
      const {endpoint,model,encryptedKey,protocol,ultrafast}=config;
      const row=connections(config).find(c=>c.id===(config.activeId||'legacy'));
      if (!endpoint || !model) throw new Error('Open Settings to connect a model for this request.');
      return { endpoint, model, protocol, ultrafast, options:row?.options,headers:row?.encryptedHeaders ? JSON.parse(await decrypt(row.encryptedHeaders)) : {}, interfaceLanguage:preferences?.read().interfaceLanguage, key: await decrypt(encryptedKey) };
    },
  };
}
module.exports = { openProfile };
