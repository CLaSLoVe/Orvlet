import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCalendarService } from '../calendar.mjs';

const safeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async text => Buffer.from(text).reverse(),
  decryptStringAsync: async bytes => ({ result: Buffer.from(bytes).reverse().toString() }),
};
test('Graph delegated sign-in, encrypted restore, verified creation, update and disconnect', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orvlet-graph-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const id = crypto.randomUUID(), clientId = crypto.randomUUID();
  const refresh = crypto.randomUUID(), bearer = crypto.randomUUID();
  const posts = [], calls = [];
  let native, page = false, denied = false;
  const request = async (address, options) => {
    const url = new URL(address);
    calls.push(url.pathname);
    assert.equal(options.redirect, 'error');
    if (url.hostname === 'login.microsoftonline.com') {
      assert.equal(options.body.get('client_id'), clientId);
      if (url.pathname.endsWith('/devicecode')) {
        assert.match(options.body.get('scope'), /Calendars.ReadWrite offline_access/);
        return Response.json({ verification_uri: 'https://microsoft.com/devicelogin', user_code: 'TEST-ONLY',
          device_code: 'fixture-device-code', interval: 1, expires_in: 30 });
      }
      if (options.body.get('grant_type') === 'refresh_token') assert.equal(options.body.get('refresh_token'), refresh);
      else assert.equal(options.body.get('device_code'), 'fixture-device-code');
      return Response.json({ access_token: bearer, refresh_token: refresh, expires_in: 3600 });
    }
    assert.equal(url.origin, 'https://graph.microsoft.com');
    assert.equal(options.headers.Authorization, 'Bearer ' + bearer);
    assert.match(options.headers.Prefer, /ImmutableId/);
    if (url.pathname.endsWith('/calendars')) {
      if (page === 'evil') return Response.json({ value: [], '@odata.nextLink': 'https://other.example/calendar' });
      return Response.json({ value: [{ id: 'work', name: 'Work', canEdit: true, isDefaultCalendar: true }] });
    }
    if (url.pathname.endsWith('/calendarView')) return Response.json({ value: native ? [native] : [] });
    if (url.pathname.endsWith('/calendars/work')) return Response.json({ id: 'work', name: 'Work' });
    const data = options.body && JSON.parse(options.body);
    if (options.method === 'POST') {
      assert.ok(data.transactionId);
      assert.ok(!data.attendees && !data.isOnlineMeeting);
      if (denied) return Response.json({}, { status: 403 });
      if (data.isAllDay) {
        assert.equal(data.start.timeZone, 'Asia/Hong_Kong');
        assert.equal(data.start.dateTime, '2027-05-11T00:00:00');
      } else assert.equal(data.start.dateTime, '2027-05-10T01:00:00');
      native = { ...data, id, type: 'singleInstance', attendees: [], originalStartTimeZone: data.start.timeZone, '@odata.etag': '"1"' };
      posts.push(data);
      return Response.json({ id }, { status: 201 });
    }
    assert.equal(url.pathname, '/v1.0/me/calendars/work/events/' + id);
    if (options.method === 'PATCH') {
      assert.equal(options.headers['If-Match'], '"1"');
      native = { ...native, ...data };
    }
    if (native.isAllDay && options.headers.Prefer.includes('timezone="UTC"')) {
      return Response.json({ ...native, start: { dateTime: '2027-05-10T16:00:00' }, end: { dateTime: '2027-05-11T16:00:00' } });
    }
    return Response.json(native);
  };
  const make = () => createCalendarService(dir, { safeStorage, fetch: request });
  const calendar = make();
  assert.deepEqual(await calendar.connect(clientId), { verificationUri: 'https://microsoft.com/devicelogin', userCode: 'TEST-ONLY' });
  assert.equal((await calendar.finishLogin()).connected, true);
  const serialized = fs.readFileSync(path.join(dir, 'calendar', 'microsoft-calendar.json'), 'utf8');
  assert.ok(!serialized.includes(refresh) && !serialized.includes(bearer));
  const restored = make();
  const requestEvent = { title: 'Planning', start: '2027-05-10T09:00', timeZone: 'Asia/Hong_Kong', eventType: 'meeting' };
  const saved = await restored.save(requestEvent);
  assert.equal(saved.provider, 'graph');
  assert.equal(saved.calendar, 'Work');
  assert.equal(saved.event.start, '2027-05-10T09:00:00');
  const repeat = await restored.save(requestEvent);
  assert.equal(repeat.uid, saved.uid);
  assert.equal(repeat.status, 'exists');
  assert.equal(posts.length, 1);
  const moved = await restored.save({ ...saved.event, title: 'Updated planning', url: 'https://example.org/agenda' }, { previous: saved });
  assert.equal(moved.uid, id);
  assert.equal(moved.event.url, 'https://example.org/agenda');
  assert.ok((await restored.ics(moved)).includes('URL:https://example.org/agenda'));
  const holiday = { ...requestEvent, title: 'Holiday', start: '2027-05-11', allDay: true };
  denied = true;
  await assert.rejects(restored.save(holiday), /403/);
  denied = false;
  const day = await restored.save(holiday);
  assert.equal(day.event.start, '2027-05-11T00:00:00');
  assert.equal((await restored.read(day)).event.end, '2027-05-12T00:00:00');
  page = 'evil';
  await assert.rejects(restored.list('graph'), /destination/);
  assert.ok(!calls.includes('/calendar'));
  restored.disconnect();
  assert.equal(make().account().connected, false);
  await assert.rejects(restored.read(moved), /Connect Microsoft/);
});
