// Wall times are kept alongside their IANA zone. All-day dates have an exclusive end.
const clocks = new Map();
function wallClock(zone) {
  if (typeof zone !== 'string' || zone.length > 100) throw Error('Choose an IANA time zone.');
  if (!clocks.has(zone)) {
    let clock;
    try {
      clock = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    } catch { throw Error('Choose a valid IANA time zone.'); }
    if (clocks.size > 64) clocks.clear();
    clocks.set(zone, clock);
  }
  return clocks.get(zone);
}

export function wallTime(ms, zone) {
  const parts = Object.fromEntries(wallClock(zone).formatToParts(ms).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

function wallStamp(value, allDay) {
  if (typeof value !== 'string') throw Error('Enter an event date and time.');
  let date = value;
  if (allDay && /^\d{4}-\d{2}-\d{2}$/.test(date)) date += 'T00:00:00';
  if (/^\d{4}-\d{2}-\d{2}T\d\d:\d\d$/.test(date)) date += ':00';
  const stamp = Date.parse(date + 'Z');
  if (!/^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d$/.test(date) || !Number.isFinite(stamp)
      || new Date(stamp).toISOString().slice(0, 19) !== date || (allDay && !date.endsWith('T00:00:00'))) {
    throw Error('Enter a valid event date and time. All-day dates must begin at midnight.');
  }
  return date;
}

export function wallMillis(value, zone) {
  const utc = Date.parse(value + 'Z');
  const hour = 3600000;
  const candidates = new Set();
  // Offsets either side of a clock transition can differ by 30 minutes, an hour, or a day.
  for (const sample of [utc - 36 * hour, utc, utc + 36 * hour]) {
    const offset = Date.parse(wallTime(sample, zone) + 'Z') - sample;
    const instant = utc - offset;
    if (wallTime(instant, zone) === value) candidates.add(instant);
  }
  if (candidates.size !== 1) {
    throw Error('This local time is missing or occurs twice at a clock change. Specify the time in UTC.');
  }
  return [...candidates][0];
}

function string(value, limit, name) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) throw Error('Invalid calendar ' + name + '.');
  return value.replace(/\r\n?/g, '\n').trim();
}

export function normalizeCalendarEvent(raw) {
  if (!raw || typeof raw !== 'object') throw Error('Enter your event details.');
  const title = string(raw.title, 1000, 'title');
  if (!title) throw Error('Enter the event title.');
  if (raw.allDay != null && typeof raw.allDay !== 'boolean') throw Error('Choose an all-day or timed event.');
  const allDay = raw.allDay === true;
  const timeZone = raw.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  wallClock(timeZone);
  const start = wallStamp(raw.start, allDay);
  const startMs = allDay ? Date.parse(start + 'Z') : wallMillis(start, timeZone);
  const eventType = string(raw.eventType, 60, 'type');
  let end, assumedEnd = false;
  if (raw.end) {
    end = wallStamp(raw.end, allDay);
    assumedEnd = !allDay && ['meeting', 'seminar', 'lecture'].includes(eventType)
      && raw.assumedEnd === true && wallMillis(end, timeZone) === startMs + 3600000;
  } else if (allDay) {
    end = new Date(startMs + 86400000).toISOString().slice(0, 19);
  } else if (['meeting', 'seminar', 'lecture'].includes(eventType)) {
    end = wallTime(startMs + 3600000, timeZone);
    assumedEnd = true;
  } else {
    throw Error('What time does this event end? Include its end time in your request.');
  }
  const endMs = allDay ? Date.parse(end + 'Z') : wallMillis(end, timeZone);
  if (endMs <= startMs) throw Error('The event must end after it starts.');
  const url = string(raw.url, 8192, 'link');
  if (url) {
    let address;
    try { address = new URL(url); } catch {}
    if (!address || !['http:', 'https:'].includes(address.protocol) || address.username || address.password
        || /[\s\\]/u.test(url)) throw Error('Use an HTTP or HTTPS event link.');
  }
  return { title, start, end, timeZone, allDay, eventType, assumedEnd, calendar: string(raw.calendar, 500, 'name'),
    category: string(raw.category, 100, 'category'), location: string(raw.location, 2000, 'location'),
    notes: string(raw.notes, 16000, 'notes'), url };
}

export function validCalendarEvent(event) {
  try { normalizeCalendarEvent(event); return true; } catch { return false; }
}

export function validCalendarReceipt(receipt, event) {
  if (!receipt || !['local', 'outlook', 'graph'].includes(receipt.provider) || receipt.verified !== true
      || !['created', 'updated', 'exists'].includes(receipt.status)
      || typeof receipt.uid !== 'string' || !receipt.uid || receipt.uid.length > 4096
      || typeof receipt.storeId !== 'string' || !receipt.storeId || receipt.storeId.length > 4096
      || typeof receipt.calendar !== 'string' || !receipt.calendar || receipt.calendar.length > 500) return false;
  try {
    const saved = normalizeCalendarEvent(receipt.event);
    return saved.calendar === receipt.calendar && JSON.stringify(saved) === JSON.stringify(normalizeCalendarEvent(event));
  } catch { return false; }
}

export function calendarValue(task, localZone=Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const event = task.event;
  const format = new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', ...(event.allDay ? {} : { hour: '2-digit', minute: '2-digit' }),
    timeZone: event.allDay ? 'UTC' : localZone,
  });
  return format.format(event.allDay ? Date.parse(event.start + 'Z') : wallMillis(event.start, event.timeZone));
}

export function calendarRecord(receipt) {
  const e = receipt.event;
  const range = e.allDay ? e.start.slice(0, 10) + ' – ' + new Date(Date.parse(e.end + 'Z') - 86400000).toISOString().slice(0, 10) + ' (all day)'
    : e.start.replace('T', ' ') + ' – ' + e.end.replace('T', ' ') + ' (' + e.timeZone + ')';
  return [e.title, range, receipt.calendar, e.assumedEnd && 'End time assumed: one hour.', e.location, e.notes, e.url].filter(Boolean).join('\n');
}

// Unambiguous offline entry. Other descriptions are interpreted by the configured model.
export function parseCalendarRequest(prompt) {
  if (typeof prompt !== 'string') return null;
  const match = prompt.trim().match(/^(?:(Orvlet|Outlook)\s*)?(?:calendar|日历|日程)\s*[:：]\s*(\d{4}-\d\d-\d\d)\s+(\d\d:\d\d)\s*[-–至]\s*(\d\d:\d\d)\s+(.+)$/iu);
  if (!match) return null;
  const [, calendar, day, start, end, title] = match;
  return { kind: 'calendar', title: title.slice(0, 80), event: normalizeCalendarEvent({
    title, start: day + 'T' + start, end: day + 'T' + end, calendar: calendar?.toLowerCase() === 'orvlet' ? 'Orvlet' : '',
  }) };
}
