import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const login = 'https://login.microsoftonline.com/common/oauth2/v2.0/';
const graph = 'https://graph.microsoft.com/v1.0/';
const scope = 'https://graph.microsoft.com/Calendars.ReadWrite offline_access';
const fields = 'id,subject,start,end,isAllDay,body,location,type,attendees,isOnlineMeeting,originalStartTimeZone';
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function component(id) {
  if (typeof id !== 'string' || !id || id === '.' || id === '..') throw Error('Invalid Microsoft calendar identifier.');
  return encodeURIComponent(id);
}

function record(value, folder) {
  const stamp = side => {
    const date = value[side]?.dateTime;
    if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(date)) {
      throw Error('Microsoft Calendar returned an invalid date.');
    }
    return date.slice(0, 19);
  };
  return { uid: value.id, storeId: folder.id, calendar: folder.name,
    title: value.subject, allDay: value.isAllDay, start: stamp('start'), end: stamp('end'),
    location: value.location?.displayName || '', body: value.body?.content || '', etag: value['@odata.etag'],
    editable: value.type === 'singleInstance' && !value.attendees?.length && !value.isOnlineMeeting };
}

export function createGraphCalendar(directory, { safeStorage, fetch: request = globalThis.fetch } = {}) {
  const file = path.join(directory, 'microsoft-calendar.json');
  let bearer, pending, generation = 0, refreshFlight, loginFlight;

  function settings() {
    if (!fs.existsSync(file)) return {};
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!uuid.test(saved.clientId) || typeof saved.refresh !== 'string' || !saved.refresh) throw Error('Reconnect Microsoft Calendar in Settings.');
    return saved;
  }
  function account() {
    const { clientId, refresh } = settings();
    return { clientId: clientId || '', connected: Boolean(refresh) };
  }

  async function oauth(endpoint, parameters) {
    const response = await request(login + endpoint, { method: 'POST', body: new URLSearchParams(parameters),
      redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(20000) });
    const data = await response.json();
    if (!response.ok && !data.error) throw Error('Microsoft sign-in is unavailable.');
    return data;
  }
  async function storeTokens(clientId, tokens, previousRefresh, epoch) {
    if (!tokens.access_token || !(tokens.refresh_token || previousRefresh) || !Number.isFinite(tokens.expires_in)) {
      throw Error('Microsoft Calendar needs permission to keep this account connected.');
    }
    const encrypted = await safeStorage.encryptStringAsync(tokens.refresh_token || previousRefresh);
    if (epoch !== generation) throw Error('The calendar connection changed.');
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify({ clientId, refresh: encrypted.toString('base64') }), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally { fs.rmSync(temporary, { force: true }); }
    bearer = { token: tokens.access_token, expires: Date.now() + tokens.expires_in * 1000 };
    return bearer.token;
  }

  async function connect(clientId) {
    if (!uuid.test(clientId)) throw Error('Enter the Microsoft public application client ID.');
    if (!safeStorage || !await safeStorage.isAsyncEncryptionAvailable()) throw Error('Secure local token storage is unavailable.');
    const epoch = ++generation;
    pending = null;
    const data = await oauth('devicecode', { client_id: clientId, scope });
    if (epoch !== generation) throw Error('The calendar connection changed.');
    let uri;
    try { uri = new URL(data.verification_uri); } catch {}
    if (!uri || uri.protocol !== 'https:' || !['microsoft.com', 'www.microsoft.com', 'login.microsoftonline.com'].includes(uri.hostname)
        || uri.username || uri.password || uri.port || !data.user_code || !data.device_code || !(data.expires_in > 0)) {
      throw Error('Microsoft could not start sign-in. Check the client ID and that public client flows are enabled.');
    }
    pending = { epoch, clientId, deviceCode: data.device_code, expires: Date.now() + data.expires_in * 1000,
      interval: Math.max(Number(data.interval) || 5, 1) * 1000 };
    return { verificationUri: uri.href, userCode: data.user_code };
  }

  function finishLogin() {
    const current = pending;
    if (!current) return Promise.reject(Error('Start Microsoft sign-in again.'));
    if (loginFlight?.epoch === current.epoch) return loginFlight.promise;
    async function poll() {
      while (current.epoch === generation && Date.now() < current.expires) {
        await delay(current.interval);
        if (current.epoch !== generation || Date.now() >= current.expires) break;
        const data = await oauth('token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          client_id: current.clientId, device_code: current.deviceCode });
        if (data.error === 'authorization_pending') continue;
        if (data.error === 'slow_down') { current.interval += 5000; continue; }
        if (data.error) throw Error('Microsoft sign-in was declined or expired. Start again in Settings.');
        await storeTokens(current.clientId, data, null, current.epoch);
        return account();
      }
      throw Error('Microsoft sign-in expired or was canceled.');
    }
    const promise = poll().finally(() => {
      if (pending === current) pending = null;
      if (loginFlight?.epoch === current.epoch) loginFlight = null;
    });
    loginFlight = { epoch: current.epoch, promise };
    return promise;
  }

  function disconnect() {
    ++generation;
    pending = null;
    bearer = null;
    refreshFlight = null;
    fs.rmSync(file, { force: true });
    return account();
  }

  async function token() {
    if (bearer && bearer.expires > Date.now() + 60000) return bearer.token;
    if (refreshFlight) return refreshFlight;
    const { clientId, refresh } = settings();
    if (!refresh) throw Error('Connect Microsoft Calendar in Settings.');
    const epoch = generation;
    const flight = (async () => {
      const secret = (await safeStorage.decryptStringAsync(Buffer.from(refresh, 'base64'))).result;
      if (epoch !== generation) throw Error('The calendar connection changed.');
      const data = await oauth('token', { client_id: clientId, grant_type: 'refresh_token', refresh_token: secret, scope });
      if (data.error) throw Error('Reconnect Microsoft Calendar in Settings.');
      return storeTokens(clientId, data, secret, epoch);
    })();
    refreshFlight = flight;
    try { return await flight; } finally { if (refreshFlight === flight) refreshFlight = null; }
  }

  async function api(route, { method = 'GET', body, etag, zone = 'UTC' } = {}) {
    const url = new URL(route, graph);
    if (url.origin !== 'https://graph.microsoft.com' || !url.pathname.startsWith('/v1.0/') || url.username || url.password
        || !/^[\w /():+.\-]{1,120}$/.test(zone)) throw Error('Invalid Microsoft Calendar destination.');
    let accessToken;
    try { accessToken = await token(); }
    catch (error) { error.writeRejected = true; throw error; }
    const headers = { Authorization: 'Bearer ' + accessToken, Accept: 'application/json',
      Prefer: 'outlook.body-content-type="text", outlook.timezone="' + zone + '", IdType="ImmutableId"' };
    if (body) headers['Content-Type'] = 'application/json';
    if (etag) headers['If-Match'] = etag;
    const response = await request(url, { method, headers, body: body ? JSON.stringify(body) : undefined,
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(25000) });
    if (!response.ok) {
      await response.body?.cancel();
      const error = Error('Microsoft Calendar returned HTTP ' + response.status + '. Check calendar access or the original event.');
      error.writeRejected = [400, 401, 403, 404, 405, 412, 422, 429].includes(response.status);
      throw error;
    }
    return response.status === 204 ? {} : response.json();
  }

  async function pages(path) {
    let next = path;
    const seen = new Set(), rows = [];
    while (next) {
      if (seen.has(next)) throw Error('Microsoft Calendar repeated a results page.');
      seen.add(next);
      const result = await api(next);
      if (!Array.isArray(result.value)) throw Error('Microsoft Calendar returned incomplete results.');
      rows.push(...result.value);
      next = result['@odata.nextLink'];
    }
    return rows;
  }
  async function list() {
    return (await pages('me/calendars?$select=id,name,canEdit,isDefaultCalendar')).filter(f => f.canEdit)
      .map(f => ({ id: f.id, name: f.name, provider: 'graph', default: Boolean(f.isDefaultCalendar) }));
  }
  const urlFor = ref => 'me/calendars/' + component(ref.storeId) + '/events/' + component(ref.uid);
  async function eventRecord(row, folder) {
    // A floating all-day date should follow the author's day even across the UTC dateline.
    if (row.isAllDay && row.originalStartTimeZone && row.originalStartTimeZone !== 'UTC') {
      row = await api(urlFor({ uid: row.id, storeId: folder.id }) + '?$select=' + fields, { zone: row.originalStartTimeZone });
    }
    return record(row, folder);
  }
  async function find(folder, event) {
    const time = Date.parse(event.start + 'Z');
    const query = new URLSearchParams({ startDateTime: new Date(time - 86400000).toISOString(),
      endDateTime: new Date(time + 86400000).toISOString(), '$select': fields });
    const rows = await pages('me/calendars/' + component(folder.id) + '/calendarView?' + query);
    const result = [];
    for (const row of rows.filter(row => row.isAllDay === event.allDay)) {
      const candidate = await eventRecord(row, folder);
      if (candidate.start === event.start) result.push(candidate);
    }
    return result;
  }
  async function read(ref) {
    const [row, folder] = await Promise.all([api(urlFor(ref) + '?$select=' + fields),
      api('me/calendars/' + component(ref.storeId) + '?$select=id,name')]);
    if (folder.id !== ref.storeId) throw Error('Microsoft Calendar returned another calendar.');
    return eventRecord(row, folder);
  }
  async function write(folder, event, previous, transactionId) {
    const timeZone = event.allDay ? event.timeZone : 'UTC';
    const body = { subject: event.title, location: { displayName: event.location }, isAllDay: event.allDay,
      start: { dateTime: event.start, timeZone }, end: { dateTime: event.end, timeZone },
      body: { contentType: 'text', content: event.body } };
    if (previous) {
      await api(urlFor(previous), { method: 'PATCH', body, etag: previous.etag });
      return previous;
    }
    body.transactionId = transactionId;
    const row = await api('me/calendars/' + component(folder.id) + '/events', { method: 'POST', body });
    return { uid: row.id, storeId: folder.id, calendar: folder.name };
  }
  return { list, find, read, write, account, connect, finishLogin, disconnect };
}
