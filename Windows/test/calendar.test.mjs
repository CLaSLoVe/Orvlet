import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequestRunner} from '../requests.mjs';
import { createCalendarService } from '../calendar.mjs';
import { normalizeCalendarEvent, validCalendarReceipt, wallMillis, calendarValue, calendarRecord, parseCalendarRequest } from '../calendar-model.mjs';

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orvlet-calendar-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const meeting = { title: '材料组会', start: '2027-02-22T09:00', eventType: 'meeting',
  timeZone: 'Asia/Hong_Kong', calendar: 'Orvlet', notes: 'Read slides,\nreview samples;', location: 'Room A' };

test('calendar wall times, all-day boundaries and meeting defaults match the requested zone', () => {
  const prepared = normalizeCalendarEvent(meeting);
  assert.equal(prepared.end, '2027-02-22T10:00:00');
  assert.equal(prepared.assumedEnd, true);
  const london=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Europe/London'});
  assert.equal(calendarValue({event:prepared},'Europe/London'),london.format(Date.parse('2027-02-22T01:00:00Z')));
  assert.equal(new Date(wallMillis(prepared.start, prepared.timeZone)).toISOString(), '2027-02-22T01:00:00.000Z');
  assert.equal(normalizeCalendarEvent({ ...meeting, allDay: true, start: '2028-02-29' }).end, '2028-03-01T00:00:00');
  assert.throws(() => normalizeCalendarEvent({ ...meeting, eventType: '' }), /end/);
  assert.throws(() => normalizeCalendarEvent({ ...meeting, end: '2027-02-21T10:00' }), /after/);
  assert.throws(() => normalizeCalendarEvent({ ...meeting, start: '2027-03-14T02:15', timeZone: 'America/New_York' }), /clock change/);
  assert.throws(() => normalizeCalendarEvent({ ...meeting, start: '2027-11-07T01:15', timeZone: 'America/New_York' }), /clock change/);
  assert.throws(() => normalizeCalendarEvent({ ...meeting, start: '2027-02-29T01:00' }), /valid event/);
  assert.equal(parseCalendarRequest('Orvlet日历：2027-03-12 14:00至15:00 组会').event.calendar, 'Orvlet');
});

test('local events are written, read back, deduplicated across restart, edited and exported', async t => {
  const directory = temporary(t);
  const service = createCalendarService(directory);
  const [a, b] = await Promise.all([service.save(meeting), service.save(meeting)]);
  assert.equal(a.status, 'created');
  assert.equal(b.status, 'exists');
  assert.equal(a.uid, b.uid);
  assert.ok(validCalendarReceipt(a, a.event));
  assert.ok(!validCalendarReceipt({ ...a, calendar: 'Different calendar' }, a.event));
  assert.ok(!validCalendarReceipt(a, { ...a.event, title: 'Another event' }));
  assert.ok(calendarRecord(a).includes('Room A'));
  const reopened = createCalendarService(directory);
  const original = await reopened.read(a);
  assert.deepEqual(original, a);
  await assert.rejects(reopened.save({ ...meeting, title: 'Similar appointment in the same room' }), /similar event/);
  const changed = await reopened.save({ ...original.event, start: '2027-02-23T10:00', end: '2027-02-23T11:30',
    title: '材料;组会,续', notes: 'Line one\n' + '项目'.repeat(100) }, { previous: original });
  assert.equal(changed.uid, original.uid);
  assert.equal(changed.status, 'updated');
  assert.equal((await reopened.read(original)).event.title, changed.event.title);
  assert.equal((await reopened.save(changed.event, { previous: changed })).status, 'exists');
  await assert.rejects(reopened.save({ ...original.event, location: 'Room C' }, { previous: original }), /changed/);
  const ics = await reopened.ics(changed);
  assert.match(ics, /DTSTART:20270223T020000Z/);
  assert.ok(ics.includes('SUMMARY:材料\\;组会\\,续'));
  assert.ok(ics.includes('DESCRIPTION:Line one\\n'));
  assert.ok(ics.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
  const allDay = await reopened.save({ ...meeting, allDay: true, start: '2028-02-29', end: '2028-03-02' });
  const dayFile = await reopened.ics(allDay);
  assert.match(dayFile, /DTSTART;VALUE=DATE:20280229/);
  assert.match(dayFile, /DTEND;VALUE=DATE:20280302/);
});

test('native readback and the write journal recover an uncertain save without another event', async t => {
  const directory = temporary(t);
  const folder = { id: 'native-folder', storeId: 'native-store', name: 'Work', default: true };
  let row, writes = 0, available = true;
  const transport = {
    list: async () => [folder],
    find: async () => row && available ? [row] : [],
    write: async (_folder, event) => {
      writes++;
      row = { ...event, uid: 'test-id', storeId: folder.storeId, calendar: folder.name };
      return row;
    },
    read: async () => { if (!available) throw Error('Lost contact with Outlook'); return row; },
  };
  const make = () => createCalendarService(directory, { providers: { outlook: transport } });
  const event = { ...meeting, calendar: 'Work' };
  await assert.rejects(make().save({ ...meeting, calendar: 'Missing' }), /Calendar unavailable/);
  await assert.rejects(make().save({ ...meeting, calendar: 'Outlook' }), /Calendar unavailable/);
  await assert.rejects(make().save(event, { signal: AbortSignal.abort() }));
  assert.equal(writes, 0);
  available = false;
  await assert.rejects(make().save(event), /Lost contact/);
  await assert.rejects(make().save(event), /unconfirmed/);
  available = true;
  const receipt = await make().save(event);
  assert.equal(receipt.status, 'exists');
  assert.equal(receipt.provider, 'outlook');
  assert.equal(writes, 1);
});

test('work and personal events choose the native preferred calendars by name and cancellation keeps their originals', async t => {
  const folders=['Personal','Work','安排','工作'].map(name=>({name,id:name}));
  let original, writes=0;
  const outlook={list:async()=>folders,find:async()=>[],write:async(f,event)=>{
    writes++;original={...event,uid:'owned',storeId:f.id,calendar:f.name};return original;
  },read:async()=>original};
  const service=createCalendarService(temporary(t),{providers:{outlook}});
  const work=await service.save({...meeting,calendar:'',category:'work'});
  assert.equal(work.calendar,'工作');
  const personal=await service.save({...meeting,calendar:'',category:'personal'});
  assert.equal(personal.calendar,'安排');
  const task={id:'event-id',kind:'calendar',title:personal.event.title,event:personal.event,receipt:personal};
  const runner=createRequestRunner({profile:{load:()=>[task]},memory:{safeCardContext:()=>({}),append(){}},calendar:service});
  const answer=await runner({prompt:'取消这个日程',requestId:'test'},new AbortController().signal);
  assert.equal(answer.taskId,task.id);assert.match(answer.message,/Outlook/);
  assert.equal((await service.read(personal)).uid,personal.uid);
  assert.equal(writes,2);
});
