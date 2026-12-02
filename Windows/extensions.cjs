const fs = require('node:fs/promises');
const { constants, createReadStream, createWriteStream } = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { Transform, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const bytesLimit = 512 * 1024 * 1024;
const countLimit = 20000;

function within(parent, child) {
  const relative = path.relative(parent, child);
  return !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);
}

function chromeId(manifest, directory) {
  let data;
  if (manifest.key !== undefined) {
    if (typeof manifest.key !== 'string' || !/^[a-zA-Z0-9+/=\s]+$/.test(manifest.key)) throw Error('Invalid extension public key.');
    data = Buffer.from(manifest.key, 'base64');
    if (!data.length) throw Error('Invalid extension public key.');
  } else {
    const nativePath = process.platform === 'win32' ? directory.replace(/^[a-z]:/, drive => drive.toUpperCase()) : directory;
    data = Buffer.from(nativePath, process.platform === 'win32' ? 'utf16le' : 'utf8');
  }
  return createHash('sha256').update(data).digest('hex').slice(0, 32).replace(/[0-9a-f]/g,
    digit => String.fromCharCode(97 + parseInt(digit, 16)));
}

async function readSmall(file) {
  if ((await fs.stat(file)).size > 1024 * 1024) throw Error('The extension metadata file is too large.');
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function packageInfo(directory) {
  const manifest = await readSmall(path.join(directory, 'manifest.json'));
  if (manifest.manifest_version !== 3 || typeof manifest.name !== 'string' || !manifest.name.trim()
      || typeof manifest.version !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(manifest.version)) {
    throw Error('Choose an unpacked Manifest V3 extension folder containing manifest.json.');
  }
  let name = manifest.name;
  const translated = name.match(/^__MSG_([\w@-]+)__$/i);
  if (translated && typeof manifest.default_locale === 'string' && /^[A-Za-z0-9_-]+$/.test(manifest.default_locale)) {
    const messages = await readSmall(path.join(directory, '_locales', manifest.default_locale, 'messages.json'));
    const key = Object.keys(messages).find(k => k.toLowerCase() === translated[1].toLowerCase());
    if (key && typeof messages[key]?.message === 'string') name = messages[key].message;
  }
  const permissions = (...groups) => {
    const result = groups.flatMap(g => g === undefined ? [] : Array.isArray(g) ? g : [null]);
    if (result.some(s => typeof s !== 'string' || !s.trim() || s.length > 4096)) throw Error('Invalid extension permissions.');
    return [...new Set(result)].sort();
  };
  const required = permissions(manifest.permissions, manifest.host_permissions,
    ...(manifest.content_scripts || []).map(script => script.matches));
  const optional = permissions(manifest.optional_permissions, manifest.optional_host_permissions);
  const page = manifest.options_ui?.page || manifest.options_page || manifest.action?.default_popup || '';
  let options = '';
  if (typeof page === 'string' && page && !/[\\:?#%\x00-\x1f]/.test(page)
      && page.split('/').every(part => part && part !== '.' && part !== '..')) {
    if ((await fs.stat(path.join(directory,page)).catch(() => null))?.isFile()) options = page;
  }
  return { manifest, name: name.trim().slice(0,200), version: manifest.version, required, optional, options };
}

// Chromium creates _metadata in unpacked packages while compiling its filtering rules.
async function copyPackage(source, destination) {
  source = await fs.realpath(source);
  const sha = createHash('sha256');
  let bytes = 0, count = 0;
  async function visit(relative, depth) {
    if (depth > 64) throw Error('Too many nested extension directories.');
    const directory = path.join(source, relative);
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const item of entries) {
      if (!relative && item.name.toLowerCase() === '_metadata') continue;
      if (++count > countLimit) throw Error('The extension exceeds the file count limit.');
      if (/[<>:"|?*\\\x00-\x1f]/.test(item.name) || /[. ]$/.test(item.name)
          || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(item.name)) throw Error('The extension contains an invalid Windows filename.');
      const name = path.join(relative,item.name);
      const input = path.join(source,name), output = destination && path.join(destination,name);
      const stat = await fs.lstat(input);
      if (stat.isSymbolicLink() || !within(source,await fs.realpath(input))) throw Error('Extension packages cannot contain links.');
      if (stat.isDirectory()) {
        if (output) await fs.mkdir(output, { mode: 0o700 });
        await visit(name,depth+1);
      } else if (stat.isFile()) {
        if (stat.size + bytes > bytesLimit) throw Error('The extension exceeds the 512 MB import limit.');
        const fileHash = createHash('sha256');
        const digest = new Transform({ transform(chunk, _enc, next) {
          bytes += chunk.length;
          if (bytes > bytesLimit) return next(Error('The extension exceeds the 512 MB import limit.'));
          fileHash.update(chunk);
          next(null, chunk);
        }});
        await pipeline(createReadStream(input,{ flags: constants.O_RDONLY | (constants.O_NOFOLLOW || 0) }), digest,
          output ? createWriteStream(output,{ flags: 'wx', mode: 0o600 })
            : new Writable({ write(_chunk,_enc,next) { next(); } }));
        sha.update(name.split(path.sep).join('/')).update('\0').update(fileHash.digest());
      } else throw Error('Extension packages may contain only regular files and folders.');
    }
  }
  await visit('',0);
  return sha.digest('hex');
}

function createExtensionManager(profile, { engine }) {
  const root = path.join(profile,'BrowserExtensions');
  const index = path.join(root,'installed.json'), packages = path.join(root,'Packages'), staging = path.join(root,'Staging');
  let entries = [], pending = null, queue = Promise.resolve(), readable = false;
  function requireIndex() {
    if (!readable) throw Error('The saved extension list is unavailable. Your installed packages have been preserved.');
  }
  function serialize(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }
  function entryFor(id) {
    const item = entries.find(item => item.id === id);
    if (!item) throw Error('This extension is no longer installed.');
    return item;
  }
  const publicEntry = ({id, name, version, enabled, options, digest}) =>
    ({ id, name, version, enabled, hasOptions: Boolean(options), shortDigest: digest.slice(0,8) });
  function apply(rows) {
    const installed = rows.map(({id,name,version,chromiumId,enabled}) =>
      ({ id, name, version, chromiumId, enabled, directory: path.join(packages,id) }));
    return engine.configure(installed.filter(row=>row.enabled), installed);
  }
  async function save(rows) {
    const tmp = index + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(tmp, JSON.stringify(rows),{ flag: 'wx', mode: 0o600 });
      await fs.rename(tmp,index);
    } finally { await fs.rm(tmp,{force:true}); }
  }
  async function configure(rows) {
    try {
      await apply(rows);
      await save(rows);
    } catch (error) {
      await apply(entries);
      throw error;
    }
    entries = rows;
  }
  function validRow(row) {
    return row && uuid.test(row.id) && /^[a-p]{32}$/.test(row.chromiumId)
      && /^[a-f\d]{64}$/.test(row.digest)
      && typeof row.name === 'string' && typeof row.version === 'string' && typeof row.enabled === 'boolean'
      && typeof row.options === 'string' && (!row.options || !/[\\:?#%\x00-\x1f]/.test(row.options)
        && row.options.split('/').every(part => part && part !== '.' && part !== '..'));
  }
  async function start() {
    readable = false;
    await fs.mkdir(packages,{recursive:true,mode:0o700});
    await fs.mkdir(staging,{recursive:true,mode:0o700});
    let rows;
    try { rows = JSON.parse(await fs.readFile(index,'utf8')); }
    catch (error) { if (error.code === 'ENOENT') rows = []; else throw Error('Could not read the saved browser extensions.'); }
    if (!Array.isArray(rows) || !rows.every(validRow) || new Set(rows.map(e=>e.id)).size!==rows.length
        || new Set(rows.map(e=>e.chromiumId)).size!==rows.length) throw Error('The saved browser extension list is invalid.');
    for (const owned of await fs.readdir(staging)) if (uuid.test(owned)) await fs.rm(path.join(staging,owned),{recursive:true,force:true});
    for (const owned of await fs.readdir(packages)) if (uuid.test(owned) && !rows.some(r=>r.id===owned)) {
      await fs.rm(path.join(packages,owned),{recursive:true,force:true});
    }
    entries = rows;
    readable = true;
    await apply(rows);
  }
  async function prepare(source) {
    requireIndex();
    if (pending) {
      await fs.rm(path.join(staging,pending.id),{recursive:true,force:true});
      pending = null;
    }
    if ((await fs.lstat(source)).isSymbolicLink()) throw Error('Choose the extension folder itself.');
    const original = await fs.realpath(source), owned = await fs.realpath(root);
    if (within(original,owned) || within(owned,original)) throw Error('Choose an extension folder outside Orvlet’s extension store.');
    const metadata = await fs.lstat(path.join(original,'manifest.json')).catch(() => null);
    if (!metadata?.isFile()) throw Error('Choose the unpacked extension folder that contains manifest.json.');
    const token = randomUUID(), temporary = path.join(staging,token);
    await fs.mkdir(temporary,{mode:0o700});
    try {
      const digest = await copyPackage(original,temporary);
      const { manifest,name,version,required,optional,options } = await packageInfo(temporary);
      const canonical = path.join(await fs.realpath(packages),token);
      const chromiumId = chromeId(manifest,canonical);
      if (entries.some(e => e.digest===digest || e.chromiumId===chromiumId)) throw Error('This extension is already installed.');
      pending = { id:token, chromiumId, digest, name, version, enabled:true, options };
      return { token, name, version, permissions: required, optionalPermissions: optional };
    } catch (error) {
      await fs.rm(temporary,{recursive:true,force:true});
      throw error;
    }
  }
  async function install(token) {
    requireIndex();
    if (!pending || token !== pending.id) throw Error('Review the extension before installing it.');
    const source = path.join(staging,token), target = path.join(packages,token);
    if (pending.digest !== await copyPackage(source)) throw Error('The extension changed during review. Import it again.');
    await fs.rename(source,target);
    try {
      await configure([...entries,pending]);
    } catch (error) {
      await fs.rename(target,source);
      throw error;
    }
    pending = null;
  }
  return {
    start: () => serialize(start),
    list: async () => { await queue; requireIndex(); return entries.map(publicEntry); },
    prepare: source => serialize(() => prepare(source)),
    cancel: token => serialize(async () => {
      if (!pending || pending.id !== token) return;
      await fs.rm(path.join(staging,token),{recursive:true,force:true});
      pending = null;
    }),
    install: token => serialize(() => install(token)),
    enable: (id,value) => serialize(async () => {
      requireIndex();
      if (typeof value!=='boolean') throw Error('Choose the extension’s enabled state.');
      if (entryFor(id).enabled!==value) await configure(entries.map(entry => entry.id===id ? {...entry,enabled:value} : entry));
    }),
    remove: id => serialize(async () => {
      requireIndex();
      entryFor(id);
      await configure(entries.filter(entry => entry.id!==id));
      await fs.rm(path.join(packages,id),{recursive:true,force:true,maxRetries:4,retryDelay:100});
    }),
    open: (id,shouldPresent) => serialize(async () => {
      const entry=entryFor(id);
      if (!entry.enabled || !entry.options) throw Error('This extension has no available settings page.');
      const route = entry.options.split('/').map(encodeURIComponent).join('/');
      await engine.open('chrome-extension://'+entry.chromiumId+'/'+route,shouldPresent);
    }),
  };
}
module.exports = { createExtensionManager };
