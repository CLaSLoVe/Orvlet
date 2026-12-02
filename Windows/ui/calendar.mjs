import { normalizeCalendarEvent, wallMillis, wallTime } from '../calendar-model.mjs';
import { field, node, button, errorText } from './elements.mjs';

export function calendarDetails(form, task) {
  const receipt = task.receipt;
  const location = { outlook: 'Classic Outlook', graph: 'Microsoft Calendar', local: 'On this device' }[receipt.provider];
  form.append(node('p', 'explanation', receipt.calendar + ' (' + location + ')'));
  const event=receipt.event;
  if(event.allDay) return;
  const localZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const start=wallMillis(event.start,event.timeZone), end=wallMillis(event.end,event.timeZone);
  const differs=wallTime(start,localZone)!==event.start || wallTime(end,localZone)!==event.end;
  if(differs) {
    const format=new Intl.DateTimeFormat(undefined,{timeZone:localZone,month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    form.append(node('p','explanation',format.formatRange(start,end)+' · '+localZone.replaceAll('_',' ')));
  }
}

function adjacentDay(value, days) {
  return new Date(Date.parse(value.slice(0, 10) + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
}

export function calendarEditor(form, task) {
  const event = task.event;
  calendarDetails(form, task);
  const start = field('Starts', 'eventStart', event.start, event.allDay ? 'date' : 'datetime-local');
  const end = field(event.allDay ? 'Last day' : 'Ends', 'eventEnd', event.end, event.allDay ? 'date' : 'datetime-local');
  const startInput = start.lastChild, endInput = end.lastChild;
  startInput.required = true;
  endInput.required = true;
  if (event.allDay) {
    startInput.value = event.start.slice(0, 10);
    endInput.value = adjacentDay(event.end, -1);
  } else {
    startInput.step = endInput.step = '1';
  }
  form.append(start, end);
  if (event.assumedEnd) form.append(node('p', 'explanation', 'End time assumed: one hour.'));
  const more = node('details');
  more.append(node('summary', 'subtle-button', 'Event details'));
  const fields = node('div', 'fields');
  fields.append(field('Time zone', 'eventZone', event.timeZone),
    field('Location', 'eventLocation', event.location), field('Notes', 'eventNotes', event.notes, 'textarea'),
    field('Event link', 'eventUrl', event.url, 'url'));
  more.append(fields);
  form.append(more);
  const status = node('p', 'message');
  const exportButton = button('Export .ics', 'subtle-button', async () => {
    exportButton.disabled = true;
    try { await window.orvlet.exportCalendar(task.id); status.textContent = ''; }
    catch (error) { status.textContent = errorText(error); }
    finally { exportButton.disabled = false; }
  });
  status.setAttribute('role', 'status');
  form.append(exportButton, status);
  return () => {
    const name = form.elements.title?.value.trim();
    const read = key => form.elements.namedItem(key).value;
    return normalizeCalendarEvent({ ...event, title: name && name !== task.title ? name : event.title,
      start: startInput.value, end: event.allDay ? adjacentDay(endInput.value, 1) : endInput.value,
      timeZone: read('eventZone'), location: read('eventLocation'), notes: read('eventNotes'), url: read('eventUrl') });
  };
}
