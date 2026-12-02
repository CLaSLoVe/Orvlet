import {taskRanking} from './task-ranking.mjs';
import {hasOriginalSource,taskClicks} from './task-clicks.mjs';
import {createCommandWindow} from './command-window.mjs';
import {renderWorkspace} from './workspace.mjs';
import {playCue} from './notification-sound.mjs';
import {musicCard} from './music.mjs';
import {queueAction} from '../music-queue.mjs';
import { clockFields, liveFields, timerFields } from './card-details.mjs';
import { timerChange } from '../core.mjs';
import {
  createTask, evaluateCalculator, formatReading, remainingMs,
  taskValue, toggleTimer, uniqueTitle, validateTask,
} from '../core.mjs';

import { node, button, errorText, field, icon } from './elements.mjs';
import { currencyEditor } from './currency.mjs';
import { calendarEditor } from './calendar.mjs';
import { calendarConnection } from './calendar-connection.mjs';
import { extensionSettings } from './extensions.mjs';
import { renderBrowserDetail } from './browser.mjs';
import { renderMemorySettings, renderTaskHistory } from './memory.mjs';
import { renderArchive } from './archive.mjs';

import { installPreferences } from './preferences.mjs';
let settingsPages;
const api = window.orvlet;
const commandPanel=createCommandWindow(api);
const $ = selector => document.querySelector(selector) || commandPanel.find(selector);
const list = $('#tasks');
const clicks = taskClicks(document);
const composer = $('#composer');
const request = $('#request');
const settingsForm = $('#model-form');
const menu = $('#task-menu');
const playing = new Map();
const busyMedia = new Map();
let tasks = [];
let submitted = [];
let conversationId = null;
let editingFailure = null;
let unreadReply = null;
const pendingRequests = new Map();
let ready = false;
let expanded = null;
let menuTask = null;
let dragId = null;
let composeVersion = 0;
let saveQueue = Promise.resolve();

let capsuleMode = 'closed';
let lastCapsuleRows = '';
const ranking=taskRanking(localStorage);
let learnedOrder=[],railIdle=false,rankTimer;
function orderedTasks() {
  if(ranking.manual || !learnedOrder.length) return tasks;
  const byId=new Map(tasks.map(task=>[task.id,task]));
  return [...tasks.filter(task=>!task.hiddenFromStrip&&!learnedOrder.includes(task.id)),...learnedOrder.map(id=>byId.get(id)).filter(task=>task&&!task.hiddenFromStrip),...tasks.filter(task=>task.hiddenFromStrip)];
}
function scheduleRanking() {
  clearTimeout(rankTimer);
  if(!railIdle || capsuleMode!=='closed' || commandPanel.active || pendingRequests.size || ranking.manual)return;
  rankTimer=setTimeout(()=>{
    const next=ranking.ranked(tasks.filter(task=>!task.hiddenFromStrip),playing).map(task=>task.id);
    if(next.join()===learnedOrder.join())return;
    learnedOrder=next;renderList();syncCapsule();
  },3000);
}
function signalUsage(task,signal){ranking.record(task,signal);scheduleRanking();}
function hideFromStrip(task){
  if(!task.hiddenFromStrip)signalUsage(task,'hide');
  replaceTask({...task,hiddenFromStrip:!task.hiddenFromStrip});syncCapsule();
}
const drafts = new Map();
function primaryTimer(order){
  const timers=order.filter(task=>task.kind==='timer' && !task.timerLauncher);
  return timers.filter(task=>task.timerNotice).sort((a,b)=>(b.timerHistory?.at(-1)?.at||0)-(a.timerHistory?.at(-1)?.at||0))[0]
    || timers.filter(task=>task.deadline!==null).sort((a,b)=>a.deadline-b.deadline)[0]
    || timers.find(task=>remainingMs(task)>0) || timers[0] || order.find(task=>task.timerLauncher);
}
function updateTimerShelf(order){
  const primary=primaryTimer(order.filter(t=>!t.hiddenFromStrip)) || primaryTimer(order);
  for(const task of order.filter(t=>t.kind==='timer')){
    const row=rowFor(task.id);
    if(!row)continue;
    row.classList.toggle('timer-member',task!==primary);
    const label=row.querySelector('.timer-shelf-value');
    const text=task.timerLauncher?'Ready':[task.title,displayValue(task)].filter(Boolean).join(' · ');
    if(label.textContent!==text)label.textContent=text;
  }
}
function syncCapsule(){
  if(!ready) return;
  const order=orderedTasks();
  const primary=primaryTimer(order.filter(task=>!task.hiddenFromStrip));
  updateTimerShelf(order);
  const rows=order.map(task=>{
    const control=rowFor(task.id)?.querySelector('.transport');
    const symbol=control?.querySelector('use')?.getAttribute('href')?.replace('#i-','');
    return {id:task.id,kind:task.kind,title:task.title,source:hasOriginalSource(task),grouped:task.kind==='timer' && task!==primary,value:task.timerLauncher?'Ready':displayValue(task),hidden:task.hiddenFromStrip===true,control:control?.getAttribute('aria-label'),
      symbol,disabled:control?.disabled||false};
  });
  if(unreadReply) rows.unshift({...unreadReply,activity:true});
  for(const run of pendingRequests.values()){
    rows.unshift({id:run.id,title:run.title,activity:true,value:run.error || 'Working…',
      control:run.error?null:'Stop request',symbol:'stop'});
  }
  const key=JSON.stringify(rows);
  if(key!==lastCapsuleRows){lastCapsuleRows=key; return api.syncCapsule(rows).catch(showError);}
}
function capsuleModeChanged(mode){
  clicks.cancel();
  document.body.classList.remove('editing-tasks');
  $('#edit-tasks').setAttribute('aria-pressed','false');
  $('#edit-tasks').setAttribute('aria-label','Edit tasks');
  capsuleMode=mode;
  document.body.dataset.shell=mode;
  $('#keep-open').hidden=mode!=='detail';
  $('#pinned-tasks').hidden=true;
  $('#keep-open').setAttribute('aria-pressed','false');
}
$('#edit-tasks').onclick=()=>{
  const editing=document.body.classList.toggle('editing-tasks');
  $('#edit-tasks').setAttribute('aria-pressed',String(editing));
  $('#edit-tasks').setAttribute('aria-label',editing?'Done':'Edit tasks');
};
$('#keep-open').onclick=()=>api.capsuleAction('pin');
$('#home-title').addEventListener('dblclick', () => {
  const task=taskById(expanded);
  if (capsuleMode==='detail' && task && hasOriginalSource(task)) openSource(task);
});
$('#pinned-tasks').onclick=()=>api.capsuleAction('shelf');
api.onCapsule(async ({type,id,other})=>{
  if(type==='click-interval'){clicks.setInterval(other);return;}
  if(type==='source-error'){showError(new Error(other));return;}
  if(type==='focus-task'){
    const item=rowFor(id);
    const target=item?.classList.contains('timer-member') && !item.offsetHeight
      ? list.querySelector('.timer-entry:not(.timer-member)') : item;
    (target?.querySelector('.row-open') || $('#add')).focus();
    return;
  }
  const task=taskById(id);
  if(type==='idle'){railIdle=Boolean(other);scheduleRanking();return;}
  if(type==='separate-command'){
    if(commandPanel.open()) openComposer(id);
    return;
  }
  if(type==='close-command'){
    if(!composer.hidden)drafts.set(conversationId,request.value);
    commandPanel.close();
    composer.hidden=true;
    return;
  }
  if(type==='shelf-from-pin'){
    $('#pinned-tasks').hidden=false;$('#pinned-tasks').textContent='Return to card';return;
  }
  if(type==='pin'){
    $('#pinned-tasks').textContent='Tasks';
    $('#keep-open').setAttribute('aria-pressed',String(other));$('#pinned-tasks').hidden=!other;
    return;
  }
  if(pendingRequests.has(id)){
    if(type==='control') await stopRequest(pendingRequests.get(id));
    else if(type==='detail') await api.capsuleAction('shelf');
    return;
  }
  if(type==='control') return task?.timerLauncher ? api.capsuleAction('detail',task.id) : transport(task,'toggle');
  if(type==='move') return moveTask(id,orderedTasks().findIndex(t=>t.id===other));
  if(type==='toggle-hidden'&&task){hideFromStrip(task);return;}
  if(type==='archive'&&task){menuTask=id;$('#archive').click();return;}
  if(type==='closed') {
    if(!composer.hidden) drafts.set(conversationId,request.value);
    composer.hidden=true;
    capsuleModeChanged('closed');
    return;
  }
  capsuleModeChanged(type);
  if(type==='shelf' && unreadReply){unreadReply=null;syncCapsule();}
  if(type==='settings'){await $('#settings-open').click();return;}
  goHome();closeDetail();
  if(type==='compose') {openComposer(id);return;}
  setComposer(false);
  if(type==='detail'&&task) {
    signalUsage(task,'open');openDetail(id);$('#home-title').textContent=task.title;
    rowFor(id)?.setAttribute('data-capsule-detail','true');
  }
});
document.documentElement.addEventListener('pointerenter',()=>{if(capsuleMode==='detail')api.capsuleAction('enter');});
document.documentElement.addEventListener('pointerleave',()=>{if(capsuleMode==='detail')api.capsuleAction('leave');});
document.addEventListener('keydown',event=>{
  if(capsuleMode==='closed'||event.isComposing||menu.matches(':popover-open'))return;
  if(event.key==='Escape'||(event.ctrlKey&&event.key.toLowerCase()==='w')){
    if(!$('#open-address').hidden)return;
    event.preventDefault(); event.stopImmediatePropagation();api.capsuleAction('dismiss');
  }
},true);

function showError(error) {
  const output = $('#error');
  output.textContent = error ? errorText(error) : '';
  output.hidden = !error;
  if (error) output.scrollIntoView({ block: 'nearest' });
}

function persist() {
  const before = submitted;
  const snapshot = structuredClone(tasks);
  submitted = snapshot;
  const write = saveQueue.then(() => api.save(before, snapshot));
  saveQueue = write.catch(showError);
  return write;
}

async function reloadTasks() {
  // A drag or a timer can write again while the desktop process is reading.
  let previous, saved;
  do {
    previous = saveQueue;
    await previous;
    saved = await api.load();
  } while (previous !== saveQueue);
  if (!Array.isArray(saved) || !saved.every(validateTask)) throw new Error('The saved tasks could not be loaded.');
  tasks = structuredClone(saved);
  submitted = structuredClone(saved);
  renderList();
}

function replaceTask(task) {
  const index = tasks.findIndex(item => item.id === task.id);
  if (index < 0) return;
  tasks[index] = task;
  persist();
}

function taskById(id) {
  return tasks.find(task => task.id === id);
}

function rowFor(id) {
  return [...list.children].find(row => row.dataset.id === id);
}

function showCommandReply() {
  const reply = $('#command-reply');
  const text = conversationId ? '' : unreadReply?.value || '';
  reply.textContent = text;
  reply.hidden = !text;
}

function setComposer(open, focus = false) {
  const empty = !tasks.length && !pendingRequests.size;
  composer.hidden = !(open || empty);
  if (!open || !taskById(conversationId)) conversationId = null;
  const selected = taskById(conversationId);
  $('#conversation').hidden = !selected;
  $('#choose-audio').hidden = Boolean(selected);
  request.placeholder = selected ? 'Continue ' + selected.title : 'What can I take care of?';
  showCommandReply();
  updateSendButton();
  if(commandPanel.active) {
    $('#cancel-compose').hidden=false;
    if(focus)request.focus();
    return;
  }
  $('#add').hidden = !composer.hidden;
  $('#home-title').textContent = selected ? selected.title : empty ? 'Add a task' : 'Tasks';
  $('#examples').hidden = !empty;
  $('#cancel-compose').hidden = empty && capsuleMode!=='compose';
  if (focus) request.focus();
}

function goHome() {
  $('#settings').hidden = true;
  $('#archive-settings').open = false;
  $('#home').hidden = false;
  settingsForm.elements.key.value = '';
  settingsForm.elements.decisionKey.value = '';
  showError(null);
}

function openComposer(id) {
  if (!ready) return;
  $('#open-address').hidden = true;
  composeVersion++;
  const selected = typeof id === 'string' ? id : null;
  if (!composer.hidden) drafts.set(conversationId,request.value);
  conversationId = selected;
  request.value=drafts.get(selected)||'';
  if(editingFailure && editingFailure.taskId===selected){
    request.value=editingFailure.prompt;
    pendingRequests.delete(editingFailure.id);
    editingFailure=null;
    syncCapsule();renderPending();
  }
  $('#conversation').open = false;
  $('#task-history').replaceChildren();
  if(!commandPanel.active) goHome();
  setComposer(true, true);
}

function displayValue(task) {
  if (task.kind === 'music') {
    if (playing.get(task.id)) return 'Playing';
    if (!task.url && task.query) return 'Choose a track';
    return playing.has(task.id) ? 'Paused' : 'Ready to play';
  }
  if (task.kind === 'bill') return taskValue(task) + ' each';
  if (task.notice) return task.notice.message;
  if (task.timerLauncher) return 'Ready';
  if (task.kind === 'timer' && task.timerNotice) return 'Time is up';
  if (task.kind === 'timer' && task.deadline === null && remainingMs(task) > 0)
    return taskValue(task) + ' paused';
  const value = taskValue(task);
  if (task.kind === 'link' && value === task.title) {
    const address = new URL(task.url);
    return address.pathname === '/' ? '' : address.pathname;
  }
  return value === task.title ? '' : value;
}

function updateRow(task, element = rowFor(task.id)) {
  if (!element) return;
  const row = element.firstElementChild;
  row.querySelector('.task-name').textContent = task.title;
  const value = row.querySelector('.task-value');
  const display = displayValue(task);
  if (value.textContent !== display) value.textContent = display;
  const control = row.querySelector('.transport');
  if (!control) return;
  const running = task.kind === 'timer' ? task.deadline !== null && remainingMs(task) > 0 : playing.get(task.id);
  const ended = task.kind === 'timer' && remainingMs(task) <= 0;
  const name = task.timerNotice ? 'Dismiss alarm' : running ? 'Pause' : ended ? 'Restart' : task.kind === 'timer' ? 'Resume' : 'Play';
  const label = name + ' ' + task.title;
  if (control.getAttribute('aria-label') !== label) {
    control.title = label;
    control.setAttribute('aria-label', label);
    control.replaceChildren(icon(running ? 'pause' : ended ? 'restart' : 'play'));
  }
  control.disabled = busyMedia.has(task.id);
}

async function transport(task, action,value,reportError=showError) {
  if (!task) return;
  showError(null);
  signalUsage(task,'control');
  if (task.kind === 'timer') {
    if(task.timerLauncher){api.capsuleAction('detail',task.id);return;}
    const updated = task.timerNotice && action==='toggle' ? {...task,timerNotice:false} : toggleTimer(task);
    replaceTask(updated);
    updateRow(updated);
    return;
  }
  busyMedia.set(task.id,(busyMedia.get(task.id)||0)+1);
  updateRow(task);
  try {
    const result = await api.media({id:task.id,action,value,settings:task.playerSettings});
    const live = taskById(task.id);
    if (live) {
      playing.set(task.id, result.playing);
      if (['repeat','volume','toggleMute'].includes(action) && result.ready) {
        replaceTask({...live,playerSettings:{volume:result.volume,muted:result.muted,loop:result.loop}});
      }
    }
    return result;
  } catch (error) {
    reportError(error);
  } finally {
    const pending=busyMedia.get(task.id)-1;
    if(pending) busyMedia.set(task.id,pending); else busyMedia.delete(task.id);
    const current = taskById(task.id);
    if (current) updateRow(current);
  }
}

async function openSource(task,reportError=showError) {
  if (!task) return;
  try {
    await saveQueue;
    await api.openSource({ id: task.id, kind: task.kind, url: task.url, query: task.query, title: task.title });
    if (task.kind === 'calendar') await reloadTasks();
  } catch (error) {
    reportError(error);
  }
}

function calculatorInputs(task, form) {
  return task.inputs.map((input, index) => ({
    ...input, value: form.elements.namedItem('number-' + index).valueAsNumber,
  }));
}

function calculatorFields(task, form) {
  for (const [index, input] of task.inputs.entries()) {
    const label = input.unit ? input.label + ' (' + input.unit + ')' : input.label;
    const wrapper = field(label, 'number-' + index, input.value, 'number');
    Object.assign(wrapper.lastChild, { required: true, step: 'any' });
    form.append(wrapper);
  }
  const readings = node('div', 'readings');
  readings.setAttribute('aria-live', 'polite');
  form.append(readings);
  function recalculate() {
    const preview = { ...task, inputs: calculatorInputs(task, form) };
    if (!validateTask(preview)) {
      readings.replaceChildren(node('p', 'explanation', 'Enter numbers that give a finite result.'));
      return;
    }
    readings.replaceChildren(...evaluateCalculator(preview).map(result => {
      const reading = node('div', 'reading');
      reading.append(node('span', 'result-label', result.label), node('output', 'result-number', formatReading(result)));
      return reading;
    }));
  }
  form.addEventListener('input', recalculate);
  recalculate();
}

async function moveTrack(id,action,index,before) {
  try {
    const live=taskById(id);
    const next=live && queueAction(live,action,index,before);
    if (!next) return;
    replaceTask(next);
    await saveQueue;
    if (expanded===id) openDetail(id);
    if (action==='next' || action==='previous') await transport(next,'play');
  } catch(error) { showError(error); }
}

function renderDetail(task) {
  if(task.kind==='document') {
    const detail=node('section','detail fields');
    if(task.title!==task.filename) detail.append(node('strong','',task.filename));
    detail.append(node('p','record-text',task.workFile.preview),
      button('Open original','secondary',()=>openSource(task)));
    return detail;
  }
  if(task.kind==='workspace') {
    const view=node('div','detail fields');
    renderWorkspace(view,task,api,updated=>{
      const i=tasks.findIndex(t=>t.id===updated.id);
      if(i<0)return;
      tasks[i]=updated;
      submitted=submitted.map(t=>t.id===updated.id?structuredClone(updated):t);
      updateRow(updated);
    },showError);
    return view;
  }
  if(task.kind==='music') return musicCard(task,{
    control:(action,value)=>transport(taskById(task.id),action,value),
    change:(action,index,before)=>moveTrack(task.id,action,index,before),
    state:()=>api.media({id:task.id,action:'state'}),source:()=>openSource(taskById(task.id)),error:showError,
  });
  const detail = node('div', 'detail');
  const form = node('form', 'fields');
  if (task.notice) {
    const message=node('p','record-text',task.notice.message);
    const dismiss=button('Dismiss reminder','secondary',()=>{
      const next={...taskById(task.id)}; delete next.notice;
      replaceTask(next); updateRow(next); openDetail(next.id);
    });
    form.append(message,dismiss);
  }
  let readLive, readTimer;
  let readCurrencyChanges;
  let readEvent;
  const title = field('Name', 'title', task.title);
  title.lastChild.required = true;
  title.lastChild.maxLength = 100;
  const secondaryName = ['timer','clock','weather','data','browser'].includes(task.kind);
  if (!secondaryName) form.append(title);
  if (task.kind === 'calendar') {
    readEvent = calendarEditor(form,task);
  } else if (task.kind === 'browser') {
    renderBrowserDetail(form,task,async index=>{
      try {
        await saveQueue;
        await api.pageControl({id:task.id,index,observedAt:task.receipt.observedAt});
        await reloadTasks();openDetail(task.id);
      } catch(error){showError(error);}
    });
  } else if (task.kind === 'bill') {
    const pair = node('div', 'field-pair');
    const amount = field('Total', 'amount', task.amount, 'number');
    const people = field('People', 'people', task.people, 'number');
    Object.assign(amount.lastChild, { min: '0', step: 'any', required: true });
    Object.assign(people.lastChild, { min: '1', step: '1', required: true });
    pair.append(amount, people);
    const currency = node('label', '', 'Currency');
    const select = node('select');
    select.name = 'currency';
    select.append(new Option('No currency', ''));
    const names = new Intl.DisplayNames(['en'], { type: 'currency' });
    for (const code of Intl.supportedValuesOf('currency')) {
      select.append(new Option(names.of(code) + ' (' + code + ')', code));
    }
    select.value = task.currency;
    currency.append(select);
    form.append(pair, currency);
  } else if (task.kind === 'currency') {
    readCurrencyChanges = currencyEditor(form, task, () => taskById(task.id), updated => {
      replaceTask(updated);
      updateRow(updated);
    });
  } else if (task.kind === 'calculator') {
    calculatorFields(task, form);
  } else if (task.kind === 'timer') {
    readTimer = timerFields(form,task,tasks,updated=>{
      replaceTask(updated); updateRow(updated); openDetail(task.id);
    },async(spec,prompt)=>{
      try {const started=await add(spec,prompt);await syncCapsule();if(capsuleMode==='detail')api.capsuleAction('detail',started.id);}
      catch(error){showError(error);}
    },()=>taskById(task.id),id=>{if(capsuleMode==='detail')api.capsuleAction('detail',id);else openDetail(id);});
  } else if (task.kind === 'clock') {
    clockFields(form,task);
  } else if (task.kind === 'weather' || task.kind === 'data') {
    readLive = liveFields(form,task,()=>taskById(task.id),result=>{
      const next={...taskById(task.id),...result};
      replaceTask(next); updateRow(next);
    });
  } else if (task.kind === 'note') {
    const note = field('Text', 'text', task.text, 'textarea');
    note.lastChild.required = true;
    form.append(note);
  } else if (task.kind === 'link') {
    const url = field('URL', 'url', task.url, 'url');
    url.lastChild.required = true;
    form.append(url);
  }

  if (secondaryName) {
    const rename=node('details','preference');
    rename.append(node('summary','','Rename card'),title);
    form.append(rename);
  }
  const controls = node('div', 'actions');
  const save = button('Save changes', 'primary');
  save.type = 'submit';
  controls.append(save);
  const sourceLabel = ['link', 'music', 'currency','browser','calendar','weather','data'].includes(task.kind) ? 'Open source' : 'Original request';
  controls.append(button(sourceLabel, 'secondary', () => openSource(taskById(task.id))));
  form.append(controls);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const current = taskById(task.id);
    if (!current) return;
    const fields = new FormData(form);
    const title = fields.get('title').trim();
    const updated = { ...current, title };
    if (tasks.some(other => other.id !== task.id && other.title.toLowerCase() === title.toLowerCase())) {
      showError('Another task has this name. Choose a different name.');
      return;
    }
    switch (task.kind) {
      case 'calendar':
        if (save.disabled) return;
        save.disabled = true;
        try {
          await saveQueue;
          await api.editCalendar(task.id, readEvent());
          await reloadTasks();
          showError(null);
        } catch (error) { showError(error); }
        finally { save.disabled = false; }
        return;
      case 'bill':
        Object.assign(updated, { people: Number(fields.get('people')), amount: Number(fields.get('amount')),
          currency: fields.get('currency').trim().toUpperCase() });
        break;
      case 'timer': {
        const length = readTimer();
        if (length !== current.durationMs) {
          Object.assign(updated, { durationMs: length, remainingMs: length,
            deadline: current.deadline === null ? null : Date.now() + length });
        }
        break;
      }
      case 'clock': Object.assign(updated,{zone:fields.get('zone').trim(),hourStyle:fields.get('hourStyle'),
        otherZones:fields.getAll('otherZone').map(v=>v.trim())}); break;
      case 'data': case 'weather': {
        if (save.disabled) return;
        save.disabled=true;
        try {
          const values = await readLive();
          if (!values) return;
          Object.assign(updated,values);
          if (current.kind==='weather' && current.city!==updated.city && title===current.title &&
              (title===current.city+' weather' || title.endsWith('. '+current.city+' weather'))) {
            updated.title=uniqueTitle(updated.city+' weather',tasks.filter(t=>t.id!==updated.id));
          }
        } catch (error) { showError(error); return; }
        finally { save.disabled=false; }
        break;
      }
      case 'currency':
        if (save.disabled) return;
        save.disabled = true;
        try {
          const values = await readCurrencyChanges();
          if (!form.isConnected || !values || form.elements.title.value.trim() !== title) return;
          Object.assign(updated, values);
          if (title === current.title && (updated.from !== current.from || updated.to !== current.to)) {
            const previous = current.from + ' → ' + current.to;
            if (current.title === previous || current.title.endsWith('. ' + previous)) {
              updated.title = uniqueTitle(updated.from + ' → ' + updated.to, tasks.filter(other => other.id !== updated.id));
            }
          }
        } catch (error) {
          showError(error);
          return;
        } finally { save.disabled = false; }
        break;
      case 'calculator': updated.inputs = calculatorInputs(task, form); break;
      case 'note': updated.text = fields.get('text').trim(); break;
      case 'link': updated.url = fields.get('url').trim(); break;
    }
    if (!validateTask(updated)) {
      showError('Check the values and try again.');
      return;
    }
    showError(null);
    replaceTask(updated);
    if(capsuleMode==='detail') openDetail(updated.id); else closeDetail();
    updateRow(updated);
    rowFor(updated.id)?.querySelector('.row-open')?.focus();
  });
  detail.append(form);
  return detail;
}

function closeDetail() {
  if (expanded === null) return;
  const item = rowFor(expanded);
  item?.removeAttribute('data-capsule-detail');
  item?.querySelector('.detail')?.remove();
  item?.querySelector('.row-open')?.setAttribute('aria-expanded', 'false');
  expanded = null;
}

function openDetail(id) {
  const task = taskById(id);
  const item = rowFor(id);
  if (!task || !item) return;
  closeDetail();
  expanded = id;
  if(capsuleMode==='detail') {item.dataset.capsuleDetail='true';$('#home-title').textContent=task.title;}
  item.querySelector('.row-open').setAttribute('aria-expanded', 'true');
  item.append(renderDetail(task));
}

function openMenu(id, x, y) {
  showError(null);
  menuTask = id;
  $('#hide-from-strip').textContent=taskById(id)?.hiddenFromStrip?'Show on strip':'Hide from strip';
  menu.showPopover();
  menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4)) + 'px';
  menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4)) + 'px';
  $('#continue').focus();
}

function createRow(task) {
  const item = node('li', 'task');
  item.dataset.id = task.id;
  const row = node('div', 'task-row');
  row.draggable = true;
  const open = button('', 'row-open');
  open.setAttribute('aria-expanded', 'false');
  open.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown Shift+F10');
  clicks.bind(open, () => {
    showError(null);
    if(task.kind==='timer' && capsuleMode==='shelf' && !document.body.classList.contains('editing-tasks')){
      api.capsuleAction('detail',task.id);return;
    }
    if (expanded === task.id) closeDetail();
    else {signalUsage(task,'open');openDetail(task.id);}
  }, () => {
    const current=taskById(task.id);
    if(!current) return;
    signalUsage(current,'open');
    if(hasOriginalSource(current)) openSource(current);
    else api.capsuleAction('show-detail',current.id);
  });
  const glyph = node('span', 'glyph');
  glyph.append(icon(task.kind === 'document' ? 'file' : ['calculator','workspace'].includes(task.kind) ? 'bill' : task.kind === 'weather' || task.kind === 'data' ? 'browser' : task.kind));
  const copy = node('span', 'task-copy');
  copy.append(node('span', 'task-name'), node('span', 'task-value'));
  if(task.kind==='timer'){
    item.classList.add('timer-entry');
    copy.append(node('span','timer-shelf-title','Timer'),node('span','timer-shelf-value'));
  }
  open.append(glyph, copy);
  row.append(open);
  if (task.kind === 'timer' || task.kind === 'music') {
    row.append(button('', 'icon-button transport', () => transport(taskById(task.id), 'toggle')));
  }
  const visibility=button(task.hiddenFromStrip?'Show':'Hide','edit-row',()=>{
    const current=taskById(task.id);hideFromStrip(current);
    visibility.textContent=current.hiddenFromStrip?'Hide':'Show';
  });
  const archive=button('Close','edit-row',()=>{menuTask=task.id;$('#archive').click();});
  row.append(visibility,archive);
  row.addEventListener('contextmenu', event => {
    event.preventDefault();
    openMenu(task.id, event.clientX, event.clientY);
  });
  item.append(row);
  updateRow(task, item);
  return item;
}

async function stopRequest(run) {
  if(!run || run.error) return;
  run.stopped=true;
  if(run.started) await api.cancelRequest(run.id);
}
function renderPending(){
  $('#pending').replaceChildren(...[...pendingRequests.values()].map(run=>{
    const item=node('li','task'),line=node('div','task-row'),copy=node('span','task-copy');
    item.dataset.status=run.error?'failed':'running';
    copy.append(node('span','task-name',run.title),node('span',run.error?'message error':'task-value',run.error||'Working…'));
    line.append(copy);
    if(run.error || run.taskId){
      line.append(button(run.error?'Edit request':'Add instruction','subtle-button',()=>{
        if(run.error) editingFailure=run;
        api.capsuleAction('compose',run.taskId);
      }));
    }
    line.append(button(run.error?'Dismiss':'Stop','subtle-button',()=>{
      if(run.error) {pendingRequests.delete(run.id);renderPending();syncCapsule();}
      else stopRequest(run).catch(showError);
    }));
    item.append(line);return item;
  }));
}
function renderList() {
  const restore=capsuleMode==='detail'?expanded:null;
  closeDetail();
  const order=orderedTasks();
  list.replaceChildren(...order.map(createRow));
  updateTimerShelf(order);
  if(restore){if(taskById(restore)) openDetail(restore);else api.capsuleAction('dismiss');}
}

function moveTask(id, index) {
  tasks=orderedTasks();
  const from = tasks.findIndex(task => task.id === id);
  if (from < 0 || index < 0 || index >= tasks.length || from === index) return;
  ranking.manualOrder(true);
  const [task] = tasks.splice(from, 1);
  signalUsage(task,index<from?'promote':'demote');
  tasks.splice(index, 0, task);
  const item = rowFor(id);
  list.insertBefore(item, index + 1 < tasks.length ? rowFor(tasks[index + 1].id) : null);
  persist();
}

list.addEventListener('keydown', event => {
  const item = event.target.closest('li');
  if (!item || !event.target.closest('.task-row')) return;
  if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
    event.preventDefault();
    const bounds = event.target.getBoundingClientRect();
    openMenu(item.dataset.id, bounds.left, bounds.bottom);
  } else if (event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
    event.preventDefault();
    const index = orderedTasks().findIndex(task => task.id === item.dataset.id);
    moveTask(item.dataset.id, index + (event.key === 'ArrowUp' ? -1 : 1));
    item.querySelector('.row-open').focus();
  }
});

list.addEventListener('dragstart', event => {
  const row = event.target.closest('.task-row');
  if (!row) return;
  dragId = row.parentElement.dataset.id;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', dragId);
  row.classList.add('dragging');
});
function clearDrop() {
  for (const row of list.querySelectorAll('.drop-before,.drop-after'))
    row.classList.remove('drop-before', 'drop-after');
}
function below(row, y) {
  const bounds = row.getBoundingClientRect();
  return y > bounds.top + bounds.height / 2;
}
list.addEventListener('dragover', event => {
  const row = event.target.closest('.task-row');
  clearDrop();
  if (!dragId || !row || row.parentElement.dataset.id === dragId) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  row.classList.add(below(row, event.clientY) ? 'drop-after' : 'drop-before');
});
list.addEventListener('drop', event => {
  if (!dragId) return;
  event.preventDefault();
  const row = event.target.closest('.task-row');
  if (!row) return;
  const order=orderedTasks();
  const from = order.findIndex(task => task.id === dragId);
  const to = order.findIndex(task => task.id === row.parentElement.dataset.id);
  if (from >= 0 && to >= 0 && from !== to) {
    moveTask(dragId, to + Number(below(row, event.clientY)) - Number(from < to));
  }
  clearDrop();
});
list.addEventListener('dragend', () => {
  clearDrop();
  list.querySelector('.dragging')?.classList.remove('dragging');
  dragId = null;
});

$('#hide-from-strip').addEventListener('click',()=>{
  menu.hidePopover();
  const task=taskById(menuTask);
  if(task)hideFromStrip(task);
});
$('#continue').addEventListener('click', () => {
  menu.hidePopover();
  closeDetail();
  api.capsuleAction('compose',menuTask);
});
$('#conversation').addEventListener('toggle', () => {
  if ($('#conversation').open && conversationId) renderTaskHistory($('#task-history'), conversationId, api, showError);
});
$('#archive').addEventListener('click', async () => {
  const id = menuTask;
  menu.hidePopover();
  if (!taskById(id)) return;
  const selected = conversationId === id;
  try {
    await saveQueue;
    await api.archiveTask(id);
    playing.delete(id);
    await reloadTasks();
    setComposer(!selected && !composer.hidden, !tasks.length);
    (tasks.length ? rowFor(tasks[0].id)?.querySelector('.row-open') : request)?.focus();
  } catch (error) { showError(error); }
});
$('#remove').addEventListener('click', async () => {
  const task = taskById(menuTask);
  menu.hidePopover();
  if (!task) return;
  if (task.kind === 'music') {
    try { await api.media({ ...task, action: 'stop' }); }
    catch (error) { showError(error); return; }
  }
  const index = tasks.findIndex(item => item.id === task.id);
  if (index < 0) return;
  tasks.splice(index, 1);
  if (conversationId === task.id) conversationId = null;
  if (expanded === task.id) closeDetail();
  rowFor(task.id)?.remove();
  playing.delete(task.id);
  persist();
  setComposer(!composer.hidden, !tasks.length);
  if (tasks.length) rowFor(tasks[Math.min(index, tasks.length - 1)].id)?.querySelector('.row-open')?.focus();
});

async function showMusicDetail(task) {
  if (capsuleMode==='shelf' || (capsuleMode==='detail' && expanded===task.id)) {
    signalUsage(task,'open');openDetail(task.id);
  } else {
    await syncCapsule();
    await api.capsuleAction('detail',task.id);
  }
}

async function add(spec, prompt) {
  const task = createTask(spec, prompt, tasks);
  tasks.unshift(task);
  list.prepend(createRow(task));
  request.value = '';
  setComposer(false);
  rowFor(task.id).querySelector('.row-open').focus();
  await persist();
  if (task.kind === 'music' && taskById(task.id)) {
    if(commandPanel.active) await api.capsuleAction('close-command');
    if (window.orvletPreferences?.taskStartPolicy === 'interfaceFirst') {
      await showMusicDetail(task);
    } else {
      await transport(task,'play');
      if(capsuleMode==='compose') await api.capsuleAction('dismiss');
    }
  }
  return task;
}

async function submitRequest(forceNew=false) {
  const prompt=request.value.trim();
  if(!ready || !prompt) return;
  const taskId=forceNew?null:conversationId;
  const id=crypto.randomUUID(),version=++composeVersion;
  const run={id,taskId,prompt,title:taskById(taskId)?.title || prompt.slice(0,80)};
  pendingRequests.set(id,run);
  drafts.delete(conversationId);
  request.value='';
  unreadReply=null;
  $('#outcome').hidden=true;
  showError(null);
  setComposer(false);
  syncCapsule();
  renderPending();
  try {
    await api.capsuleAction('submitted');
    await saveQueue;
    if(run.stopped)return;
    run.started=true;
    const result=await api.runRequest({prompt,taskId,requestId:id,forceNew});
    await reloadTasks();
    const task=taskById(result.taskId);
    if(result.message) {
      $('#outcome').textContent=result.message;
      $('#outcome').hidden=false;
      if(capsuleMode!=='shelf') unreadReply={id,title:run.title,value:result.message};
      showCommandReply();
    }
    const pinnedElsewhere=capsuleMode==='detail' && $('#keep-open').getAttribute('aria-pressed')==='true' && expanded!==task?.id;
    const sameEditor=version===composeVersion && !commandPanel.active && !pinnedElsewhere;
    if(result.play && task) {
      if(window.orvletPreferences?.taskStartPolicy==='interfaceFirst'){
        if(sameEditor)await showMusicDetail(task);
      } else await transport(task,'play',undefined,error=>{throw error;});
    }
    if(sameEditor && !taskId && task?.kind==='link') await openSource(task,error=>{throw error;});
  } catch(error) {
    if(!run.stopped && !/abort/i.test(String(error?.message))) run.error=errorText(error);
  } finally {
    if(!run.error)pendingRequests.delete(id);
    syncCapsule();
    renderPending();
  }
}

composer.addEventListener('submit', event => { event.preventDefault(); submitRequest(); });
function updateSendButton() {
  composer.querySelector('.send').disabled = !request.value.trim();
}
request.addEventListener('input', updateSendButton);
composer.querySelector('.command-suggestions').addEventListener('click', event => {
  const choice = event.target.closest('button[data-draft]');
  if (!choice) return;
  request.value = choice.dataset.draft;
  updateSendButton();
  request.focus();
});
window.addEventListener('orvlet-preferences', ({detail}) => {
  const shortcut = detail.registeredShortcut;
  $('#command-shortcut').textContent = shortcut ? shortcut.replace('Control','Ctrl').replaceAll('+',' + ')+' to summon' : '';
});
$('#command-settings').addEventListener('click', async () => {
  if (!composer.hidden) drafts.set(conversationId,request.value);
  if (commandPanel.active && capsuleMode==='settings') await api.capsuleAction('close-command');
  else await api.capsuleAction('settings');
});
request.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode!==229) {
    event.preventDefault();
    if(event.ctrlKey) submitRequest(true); else composer.requestSubmit();
  }
});
$('#examples').addEventListener('click', event => {
  const example = event.target.closest('[data-request]');
  if (!example || request.readOnly) return;
  request.value = example.dataset.request;
  composer.requestSubmit();
});
$('#attach-files').addEventListener('click',async()=>{
  if(request.readOnly) return;
  try{
    const files=await api.attachDocuments();
    if (files.length) request.value=[request.value.trim(),...files].filter(Boolean).join(' ');
    updateSendButton();
    request.focus();
  } catch(error){showError(error);}
});
$('#choose-audio').addEventListener('click', async () => {
  if (!ready) return;
  showError(null);
  try {
    const media = await api.chooseMedia();
    if (media) await add({ kind: 'music', title: media.title.slice(0, 100), url: media.url, query: '' }, media.title);
  } catch (error) { showError(error); }
});
const addMenu=$('#add-menu');
$('#add').addEventListener('click',()=>{
  if(capsuleMode!=='shelf'){api.capsuleAction('compose');return;}
  addMenu.showPopover();
  const frame=$('#add').getBoundingClientRect();
  addMenu.style.left=Math.max(0,frame.right-addMenu.offsetWidth)+'px';
  addMenu.style.top=frame.bottom+'px';
  $('#add-timer').focus();
});
$('#add-command').onclick=()=>{addMenu.hidePopover();api.capsuleAction('compose');};
$('#add-timer').onclick=async()=>{
  addMenu.hidePopover();
  let timer=tasks.find(t=>t.kind==='timer');
  if(!timer) {
    timer={...createTask({kind:'timer',title:'Timer',durationMs:25*60000},'Timer',tasks),timerLauncher:true,deadline:null,remainingMs:0};
    tasks.unshift(timer);renderList();await persist();await syncCapsule();
  }
  await api.capsuleAction('detail',timer.id);
};
$('#cancel-compose').addEventListener('click', () => {
  if(commandPanel.active){api.capsuleAction('close-command');return;}
  if(capsuleMode==='compose'){api.capsuleAction('dismiss');return;}
  setComposer(false, !tasks.length);
  if (tasks.length) $('#add').focus();
});

$('#settings-open').addEventListener('click', async () => {
  if(capsuleMode!=='settings') {await api.capsuleAction('settings');return;}
  $('#automatic-order').hidden=!ranking.manual;
  showError(null);
  try {
    const settings = await api.settings();
    settingsForm.elements.endpoint.value = settings.endpoint || '';
    settingsForm.elements.model.value = settings.model || '';
    settingsForm.elements.key.value = '';
    settingsForm.elements.key.placeholder = settings.hasKey ? 'Saved key' : 'Optional for local models';
    settingsForm.elements.decisionKey.value = '';
    settingsForm.elements.decisionKey.placeholder = settings.hasDecisionKey ? 'Saved routing key' : 'Optional';
    settingsForm.elements.decisionsEnabled.checked = settings.decisionsEnabled;
    settingsForm.elements.clearDecisionKey.checked = false;
    settingsForm.elements.clearDecisionKey.closest('label').hidden = !settings.hasDecisionKey;
    $('#home').hidden = true;
    $('#settings').hidden = false;
    await settingsPages.open();
    $('#tab-general').focus();
  } catch (error) { showError(error); }
});
$('#settings-back').addEventListener('click', () => { if(capsuleMode==='settings') api.capsuleAction('shelf'); else {goHome();$('#settings-open').focus();} });
settingsForm.addEventListener('submit', async event => {
  event.preventDefault();
  const save = settingsForm.querySelector('[type=submit]');
  if (save.disabled) return;
  save.disabled = true;
  try {
    await api.saveSettings({ ...Object.fromEntries(new FormData(settingsForm)),
      decisionsEnabled: settingsForm.elements.decisionsEnabled.checked,
      ...settingsPages.advanced(), ultrafast:settingsForm.elements.ultrafast.checked, clearDecisionKey: settingsForm.elements.clearDecisionKey.checked });
    const settings=await api.settings();
    settingsForm.elements.decisionKey.value='';
    settingsForm.elements.decisionKey.placeholder=settings.hasDecisionKey?'Saved routing key':'Optional';
    settingsForm.elements.clearDecisionKey.checked=false;
    settingsForm.elements.clearDecisionKey.closest('label').hidden=!settings.hasDecisionKey;
    await settingsPages.refresh();
    $('#connection-result').textContent='Saved';
  } catch (error) { showError(error); }
  finally { save.disabled = false; }
});
const addressForm = $('#open-address');
const webAddress = $('#web-address');
function closeAddress() {
  addressForm.hidden = true;
  webAddress.value = '';
  webAddress.setCustomValidity('');
  $('#add').hidden ? request.focus() : $('#add').focus();
}
$('#cancel-address').addEventListener('click', closeAddress);
webAddress.addEventListener('input', () => webAddress.setCustomValidity(''));
addressForm.addEventListener('submit', async event => {
  event.preventDefault();
  const raw = webAddress.value.trim();
  let url;
  try {
    if (!raw || /[\s\\]/.test(raw)) throw Error();
    url = new URL(raw.includes('://') ? raw : 'https://' + raw);
    if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw Error();
  } catch {
    webAddress.setCustomValidity('Enter a valid web address.');
    webAddress.reportValidity();
    return;
  }
  closeAddress();
  try {
    const task = tasks.find(card => card.kind === 'link' && card.url === url.href) || await add({kind:'link',url:url.href},url.href);
    await openSource(task);
  } catch (error) { showError(error); }
});
document.addEventListener('keydown', event => {
  if (event.key.toLowerCase() === 'l' && event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && ready) {
    event.preventDefault();
    goHome();
    addressForm.hidden = false;
    webAddress.focus();
    webAddress.select();
    return;
  }
  if (event.key === 'Escape' && !addressForm.hidden) { closeAddress(); return; }
  if (event.key !== 'Escape' || menu.matches(':popover-open')) return;
  if (!$('#settings').hidden) { goHome(); $('#settings-open').focus(); }
  else if (!composer.hidden && tasks.length) {
    setComposer(false);
    if (tasks.length) $('#add').focus();
  } else if (expanded !== null) {
    const row = rowFor(expanded);
    closeDetail();
    row?.querySelector('.row-open')?.focus();
  }
});

function onMedia({ id, playing: active, ended, title, url }) {
  const task = taskById(id);
  if (!task || task.kind !== 'music') return;
  playing.set(id, Boolean(active));
  if(active) localStorage.setItem('orvlet-playback-owner',id);
  else if(localStorage.getItem('orvlet-playback-owner')===id) localStorage.removeItem('orvlet-playback-owner');
  if(ended && !task.playerSettings?.loop && task.musicQueue?.upcoming.length) { void moveTrack(id,'next'); return; }
  const updated = { ...task };
  if (title && title !== task.title) updated.title = uniqueTitle(title, tasks.filter(other => other.id !== id));
  if (url && url !== task.url) updated.url = url;
  if ((task.title !== updated.title || task.url !== updated.url) && validateTask(updated)) {
    replaceTask(updated);
  }
  updateRow(taskById(id));
}

function tick() {
  const finished = [];
  for (const task of tasks) {
    if (task.kind !== 'timer' && task.kind !== 'clock') continue;
    if (task.kind === 'timer' && task.deadline !== null && remainingMs(task) === 0) {
      Object.assign(task,timerChange(task,'finish'));
      finished.push({ id: task.id, title: task.title });
    }
    updateRow(task);
    if (task.kind==='clock' && expanded===task.id) rowFor(task.id)?.querySelector('[data-live-clock]')?.dispatchEvent(new Event('clock-tick'));
  }
  syncCapsule();
  if (finished.length) {
    persist().then(() => Promise.all(finished.map(item => api.notifyTimer(item)))).catch(showError);
  }
}

try {
  settingsPages=await installPreferences(api,showError);
  ranking.remember(await api.memoryEnabled());
  window.addEventListener('orvlet-history',event=>ranking.remember(event.detail));
  $('#automatic-order').onclick=()=>{ranking.manualOrder(false);learnedOrder=ranking.ranked(tasks,playing).map(t=>t.id);renderList();syncCapsule();$('#automatic-order').hidden=true;};
  await reloadTasks();
  calendarConnection($('#calendar-settings'));
  extensionSettings($('#extension-settings'),api);
  $('#archive-settings').addEventListener('toggle', () => {
    if (!$('#archive-settings').open) return;
    renderArchive($('#archive-items'), api, async id => {
      await reloadTasks();
      goHome();
      setComposer(false);
      rowFor(id)?.querySelector('.row-open')?.focus();
    }, showError);
  });
  $('#memory-settings').addEventListener('toggle', () => {
    if ($('#memory-settings').open) renderMemorySettings($('#memory-items'),api,showError);
  });
  ready = true;
  api.onCompose(openComposer);
  syncCapsule();
  api.onCue(cue=>playCue(cue).catch(()=>{}));
  api.onCardsUpdated(async () => {
    const id=expanded;
    try { await reloadTasks(); if (id && taskById(id)) openDetail(id); syncCapsule(); } catch (error) {showError(error);}
  });
  api.onMedia(onMedia);
  if(window.orvletPreferences?.resumePlaybackOnLaunch && window.orvletPreferences?.restoreLastSession !== false) {
    const owner = taskById(localStorage.getItem('orvlet-playback-owner'));
    if (owner?.kind === 'music') void transport(owner,'play');
  }
  setComposer(!tasks.length, !tasks.length);
  const content = document.querySelector('main');
  let lastHeight = 0;
  function fitContent() {
    const height = Math.ceil(content.getBoundingClientRect().height);
    if (height === lastHeight) return;
    lastHeight = height;
    api.fitHeight(height);
  }
  fitContent();
  new ResizeObserver(fitContent).observe(content, { box: 'border-box' });
  tick();
  setInterval(tick, 500);
} catch (error) {
  $('#add').disabled = true;
  showError(error);
}
