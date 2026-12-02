import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeCalendarEvent, validCalendarReceipt, wallMillis, wallTime } from './calendar-model.mjs';
import { createGraphCalendar } from './calendar-graph.mjs';

function writeJson(file, object) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(object), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}

const localFolder = { id: 'Orvlet', name: 'Orvlet', provider: 'local', default: true };
function localCalendar(directory) {
  const file = path.join(directory, 'events.json');
  function records() {
    if (!fs.existsSync(file)) return [];
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(rows)) throw Error('Could not read the local calendar. The saved file is still in place.');
    return rows;
  }
  return {
    list: async () => [localFolder],
    find: async (_folder, event) => records().filter(row => row.start === event.start && row.allDay === event.allDay),
    async read(ref) {
      const record = records().find(row => row.uid === ref.uid);
      if (!record) throw Error('The event no longer exists in the Orvlet calendar.');
      return record;
    },
    async write(_folder, event, previous) {
      const rows = records();
      const index = previous ? rows.findIndex(row => row.uid === previous.uid) : -1;
      if (previous && index < 0) throw Error('The selected event no longer exists.');
      const record = { ...event, calendar: 'Orvlet', storeId: 'Orvlet', uid: previous?.uid || randomUUID() };
      if (index < 0) rows.push(record);
      else rows[index] = record;
      writeJson(file, rows);
      return record;
    },
  };
}

function outlookTransport(method, data) {
  if (process.platform !== 'win32') throw Error('Classic Outlook is available on Windows. Connect a Microsoft calendar in Settings or choose the Orvlet calendar.');
  const script = fs.readFileSync(fileURLToPath(new URL('./calendar-outlook.ps1', import.meta.url)), 'utf8');
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    // Only bundled source is executable. Event text travels exclusively through UTF-8 JSON on stdin.
    const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    let size = 0;
    const timeout = setTimeout(() => child.kill(), 30000);
    child.stdout.on('data', value => {
      size += value.length;
      if (size > 4 * 1024 * 1024) child.kill();
      else chunks.push(value);
    });
    child.stdin.on('error', () => {});
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('close', code => {
      clearTimeout(timeout);
      let message;
      try { message = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '')); } catch {}
      if (!code && message?.ok) resolve(message.result);
      else {
        const error = Error(message?.message || 'Classic Outlook did not confirm this operation. Check Outlook before retrying.');
        error.writeRejected = message?.writeRejected === true;
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify({ method, ...data }));
  });
}

function outlookCalendar() {
  return {
    list: () => outlookTransport('list', {}),
    find: (folder, event) => outlookTransport('find', { folder, event }),
    read: ref => outlookTransport('read', { ref }),
    write: (folder, event, previous) => outlookTransport('write', { folder, event, previous }),
  };
}

function providerEvent(e) {
  const stamp = value => e.allDay ? value : new Date(wallMillis(value, e.timeZone)).toISOString().slice(0, 19);
  return { title: e.title, start: stamp(e.start), end: stamp(e.end), allDay: e.allDay, timeZone: e.timeZone,
    location: e.location, body: [e.notes, e.url].filter(Boolean).join('\n\n') };
}

function normalizedBody(value) {
  return (value || '').replace(/\r\n?/g, '\n').trim();
}

function matches(row, desired) {
  return ['title', 'start', 'end', 'allDay', 'location'].every(key => row[key] === desired[key])
    && normalizedBody(row.body) === desired.body;
}

function receiptFor(row, requested, provider, status) {
  if (typeof row?.uid !== 'string' || !row.uid || typeof row.storeId !== 'string' || !row.storeId) {
    throw Error('The calendar did not confirm the event identifier.');
  }
  const convert = value => row.allDay ? value : wallTime(Date.parse(value + 'Z'), requested.timeZone);
  const body = normalizedBody(row.body);
  const url = requested.url && (body === requested.url || body.endsWith('\n\n' + requested.url)) ? requested.url : '';
  const event = normalizeCalendarEvent({ ...requested, title: row.title, start: convert(row.start), end: convert(row.end),
    calendar: row.calendar, allDay: row.allDay, location: row.location, url,
    notes: url ? body.slice(0, -url.length).trimEnd() : body });
  const receipt = { verified: true, uid: row.uid, storeId: row.storeId, provider, calendar: row.calendar,
    status, assumedEnd: event.assumedEnd, event };
  if (!validCalendarReceipt(receipt, event)) throw Error('Could not verify the event details.');
  return receipt;
}

const subjectKey = title => title.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function chooseFolder(folders, requested, category) {
  if (requested) {
    const named = folders.filter(row => [row.name, row.path].some(v => v?.toLowerCase() === requested.toLowerCase()));
    if (named.length === 1) return named[0];
    throw Error(named.length ? 'Several calendars have this name. Use the full calendar name.'
      : 'Calendar unavailable. Choose from: ' + folders.map(f => f.path || f.name).join(', '));
  }
  const preferred = category === 'personal' ? ['安排', 'Personal', 'Home'] : ['工作', 'Work'];
  return preferred.map(name => folders.find(f => f.name === name)).find(Boolean) || folders[0];
}

function icsDocument(receipt) {
  const event = receipt.event;
  const row = providerEvent(event);
  const text = value => value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, c => '\\' + c);
  const compact = value => value.replace(/[-:]/g, '');
  const stamp = value => event.allDay ? ';VALUE=DATE:' + compact(value.slice(0, 10)) : ':' + compact(value) + 'Z';
  const uid = createHash('sha256').update(JSON.stringify([receipt.provider, receipt.storeId, receipt.uid])).digest('hex');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Orvlet//Calendar//EN', 'BEGIN:VEVENT', 'UID:' + uid + '@orvlet',
    'DTSTAMP:' + compact(new Date().toISOString().slice(0, 19)) + 'Z', 'DTSTART' + stamp(row.start), 'DTEND' + stamp(row.end),
    'SUMMARY:' + text(row.title), 'LOCATION:' + text(row.location), 'DESCRIPTION:' + text(event.notes)];
  if (event.url) lines.push('URL:' + new URL(event.url).href);
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.map(line => {
    let folded = '', bytes = 0;
    for (const char of line) {
      const count = Buffer.byteLength(char);
      if (bytes + count > 75) { folded += '\r\n '; bytes = 1; }
      folded += char;
      bytes += count;
    }
    return folded;
  }).join('\r\n') + '\r\n';
}

export function createCalendarService(profileDir, options = {}) {
  const directory = path.join(profileDir, 'calendar');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const graph = createGraphCalendar(directory, options);
  const providers = { local: localCalendar(directory), outlook: outlookCalendar(), graph, ...options.providers };
  let queue = Promise.resolve();

  async function saveEvent(draft, { previous, signal } = {}) {
    signal?.throwIfAborted();
    const event = normalizeCalendarEvent(draft);
    const isLocal = event.calendar.toLowerCase() === 'orvlet';
    if (previous && !validCalendarReceipt(previous, previous.event)) throw Error('Invalid existing calendar record.');
    const provider = previous?.provider || (isLocal ? 'local' : graph.account().connected ? 'graph' : 'outlook');
    const transport = providers[provider];
    if (previous && event.calendar && event.calendar !== previous.event.calendar) throw Error('Create a new event to use another calendar.');
    const folder = previous ? null : chooseFolder(await transport.list(), event.calendar, event.category);
    if (!folder && !previous) throw Error('No writable calendar is available.');
    const desired = providerEvent(event);
    const fingerprint = JSON.stringify([provider, previous ? [previous.storeId, previous.uid] : folder.id, desired.start, subjectKey(event.title)]);
    const key = createHash('sha256').update(fingerprint).digest('hex');
    const pending = path.join(directory, key + '.pending');
    const known = previous && await transport.read(previous);
    if (known && (known.uid !== previous.uid || known.storeId !== previous.storeId)) throw Error('The calendar returned another event.');
    if (known && matches(known, desired)) {
      fs.rmSync(pending, { force: true });
      return receiptFor(known, event, provider, 'exists');
    }
    if (known && (!matches(known, providerEvent(previous.event)) || known.editable === false)) {
      throw Error('The original event changed or is a shared meeting. Review the current original before editing.');
    }
    if (!previous) {
      const candidates = (await transport.find(folder, desired)).filter(row => row.start === desired.start && row.allDay === desired.allDay);
      const subject = subjectKey(event.title);
      const existing = candidates.find(row => subjectKey(row.title) === subject);
      if (existing) {
        const verified = await transport.read(existing);
        if (verified.uid !== existing.uid || verified.storeId !== existing.storeId || verified.allDay !== desired.allDay
            || verified.start !== desired.start || subjectKey(verified.title) !== subject) throw Error('The original event changed during verification.');
        fs.rmSync(pending, { force: true });
        return receiptFor(verified, event, provider, 'exists');
      }
      const similar = candidates.some(row => {
        const other = subjectKey(row.title);
        return (Math.min(subject.length, other.length) > 16 && (subject.includes(other) || other.includes(subject)))
          || (desired.location && row.location === desired.location && row.end === desired.end);
      });
      if (similar) throw Error('A similar event is already scheduled in this calendar. Review it before adding another.');
    }
    // A confirmed record found above recovers a crash after the provider committed the write.
    if (provider !== 'local' && fs.existsSync(pending)) throw Error('A previous write is unconfirmed. Check the original calendar before retrying.');
    signal?.throwIfAborted();
    const transaction = randomUUID();
    if (provider !== 'local') fs.writeFileSync(pending, JSON.stringify({ transaction, event, provider }), { flag: 'wx', mode: 0o600 });
    let ref;
    try {
      ref = await transport.write(folder, desired, previous && { ...previous, etag: known.etag }, transaction);
    } catch (error) {
      if (provider !== 'local' && error.writeRejected) fs.rmSync(pending, { force: true });
      throw error;
    }
    const read = await transport.read(ref);
    if (!ref.uid || read.uid !== ref.uid || read.storeId !== ref.storeId || !matches(read, desired)) throw Error('Calendar read-back did not match the requested event.');
    const receipt = receiptFor(read, event, provider, previous ? 'updated' : 'created');
    if (provider !== 'local') fs.unlinkSync(pending);
    return receipt;
  }

  async function read(receipt) {
    if (!validCalendarReceipt(receipt, receipt?.event)) throw Error('Choose a saved calendar event.');
    const row = await providers[receipt.provider].read(receipt);
    if (row.uid !== receipt.uid || row.storeId !== receipt.storeId) throw Error('The calendar returned another event.');
    return receiptFor(row, receipt.event, receipt.provider, receipt.status);
  }

  return {
    save(draft, options) {
      const result = queue.then(() => saveEvent(draft, options));
      queue = result.catch(() => {});
      return result;
    },
    read,
    async list(provider) {
      if (provider) return providers[provider].list();
      if (graph.account().connected) return [...await graph.list(), localFolder];
      try { return [...await providers.outlook.list(), localFolder]; } catch { return [localFolder]; }
    },
    async ics(receipt) { return icsDocument(await read(receipt)); },
    account: graph.account, connect: graph.connect, finishLogin: graph.finishLogin, disconnect: graph.disconnect,
  };
}
