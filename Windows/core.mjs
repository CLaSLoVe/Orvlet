import {validWorkspace,workspaceSpec,workspaceValue} from './workspace.mjs';
import {validFilename,validWorkFile} from './work-file-model.mjs';
import {validRule} from './card-reminders.mjs';
import { liveKind, normalizeLive, parseWeather, validLiveSpec, validSnapshot } from './live-data.mjs';
import { normalizeCalendarEvent, validCalendarEvent, validCalendarReceipt, calendarValue } from './calendar-model.mjs';
import { browserURL, validBrowserReceipt, browserValue } from './browser-card.mjs';

// Specs describe a new card. Saved tasks also own an identity, the original request,
// and (for timers) an absolute deadline or a frozen amount of time left.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LOCAL_MEDIA = 'orvlet-media:';

function text(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function isWebURL(value) {
  if (!text(value, 8192) || !/^https?:\/\//i.test(value) || /[\s\\]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function musicURL(url) {
  return isWebURL(url) || (typeof url==='string' && url.startsWith(LOCAL_MEDIA) && UUID.test(url.slice(LOCAL_MEDIA.length)));
}
const clockFormats = new Map();
function clockFormat(zone, hourStyle = '24h') {
  if (!text(zone, 100)) throw new Error('Choose a time zone.');
  const key = zone + '/' + hourStyle;
  if (!clockFormats.has(key)) {
    const format = new Intl.DateTimeFormat(undefined, { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: hourStyle === '12h' ? 'h12' : 'h23' });
    if (clockFormats.size >= 100) clockFormats.clear();
    clockFormats.set(key, format);
  }
  return clockFormats.get(key);
}

const currencyCodes = new Set(Intl.supportedValuesOf('currency'));
export const currencyChoices = Object.freeze(['USD', 'EUR', 'CNY', 'HKD', 'JPY', 'GBP', 'AUD', 'CAD', 'CHF', 'SGD', 'KRW', 'INR']);

export function currencySourceURL(from, to) {
  if (!currencyChoices.includes(from) || !currencyChoices.includes(to)) throw new Error('Choose a supported currency pair.');
  return 'https://api.frankfurter.dev/v2/rate/' + from + '/' + to;
}

export function validQuote(quote, from, to) {
  if (!quote || quote.from !== from || quote.to !== to || !Number.isFinite(quote.rate) || quote.rate <= 0
      || (from === to && quote.rate !== 1) || typeof quote.date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(quote.date)) return false;
  const time = Date.parse(quote.date + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === quote.date;
}

// Postfix formulas contain only input IDs, number literals and these fixed operations.
const binary = new Map([
  ['+', (a, b) => a + b], ['-', (a, b) => a - b], ['*', (a, b) => a * b],
  ['/', (a, b) => a / b], ['^', Math.pow], ['min', Math.min], ['max', Math.max],
]);
const unary = new Map([['abs', Math.abs], ['sqrt', Math.sqrt], ['round', Math.round],
  ['ceil', Math.ceil], ['floor', Math.floor], ['neg', n => -n]]);
const validUnit = unit => unit === undefined || unit === '' || text(unit, 32);

export function evaluateCalculator(card) {
  if (!Array.isArray(card.inputs) || !card.inputs.length || card.inputs.length > 12 ||
      !Array.isArray(card.results) || !card.results.length || card.results.length > 8) {
    throw new Error('A calculator needs 1–12 inputs and 1–8 results.');
  }
  const inputs = new Map();
  for (const field of card.inputs) {
    if (!field || typeof field.id !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/.test(field.id)
        || inputs.has(field.id) || binary.has(field.id) || unary.has(field.id)
        || !text(field.label, 80) || !validUnit(field.unit) || !Number.isFinite(field.value)) {
      throw new Error('The calculator contains an invalid input.');
    }
    inputs.set(field.id, field.value);
  }
  const referenced = new Set();
  const readings = card.results.map(result => {
    if (!result || !text(result.label, 80) || !validUnit(result.unit) ||
        !Array.isArray(result.tokens) || !result.tokens.length || result.tokens.length > 96) {
      throw new Error('The calculator contains an invalid result.');
    }
    const stack = [];
    let usesInput = false;
    for (const token of result.tokens) {
      if (Number.isFinite(token)) stack.push(token);
      else if (inputs.has(token)) {
        stack.push(inputs.get(token));
        referenced.add(token);
        usesInput = true;
      } else if (unary.has(token) && stack.length >= 1) {
        stack.push(unary.get(token)(stack.pop()));
      } else if (binary.has(token) && stack.length >= 2) {
        const right = stack.pop();
        stack.push(binary.get(token)(stack.pop(), right));
      } else throw new Error('The calculator contains an invalid formula.');
      if (!Number.isFinite(stack.at(-1))) throw new Error('These inputs do not give a finite result.');
    }
    if (stack.length !== 1 || !usesInput) throw new Error('A result needs a formula using an input.');
    return { label: result.label, value: stack[0], unit: result.unit || '' };
  });
  if (referenced.size !== inputs.size) throw new Error('Every input must affect a result.');
  return readings;
}

const readingFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 8 });
export function formatReading({ value, unit }) {
  return readingFormat.format(value) + (unit ? ' ' + unit : '');
}

function validSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return false;
  if (spec.reminder !== undefined && (!validRule(spec.reminder) || !['weather','data','calculator','currency'].includes(spec.kind))) return false;
  if (spec.title !== undefined && !text(spec.title, 100)) return false;
  switch (spec.kind) {
    case 'document': return validFilename(spec.filename) && (validWorkFile(spec.workFile) ||
      (typeof spec.content==='string' && spec.content.length<=1048576) || (typeof spec.code==='string' && spec.code.length<=40000));
    case 'weather': case 'data': return validLiveSpec(spec);
    case 'calendar': return validCalendarEvent(spec.event);
    case 'browser': return Boolean(browserURL(spec.url));
    case 'timer':
      return Number.isSafeInteger(spec.durationMs) && spec.durationMs > 0;
    case 'bill':
      return Number.isFinite(spec.amount) && spec.amount >= 0 && spec.amount <= Number.MAX_SAFE_INTEGER
        && Number.isSafeInteger(spec.people) && spec.people > 0
        && (spec.currency === '' || currencyCodes.has(spec.currency));
    case 'currency':
      return Number.isFinite(spec.amount) && spec.amount >= 0
        && currencyChoices.includes(spec.from) && currencyChoices.includes(spec.to);
    case 'workspace': return validWorkspace(spec);
    case 'calculator':
      if (!text(spec.title, 100)) return false;
      try { evaluateCalculator(spec); return true; } catch { return false; }
    case 'music': {
      const validURL = !spec.url || musicURL(spec.url);
      return validURL && (spec.query === undefined || spec.query === '' || text(spec.query, 1000))
        && Boolean(spec.query || spec.url);
    }
    case 'clock':
      try {
        clockFormat(spec.zone);
        if (spec.otherZones !== undefined && (!Array.isArray(spec.otherZones) || spec.otherZones.length>5 ||
            !spec.otherZones.every(zone=>Boolean(clockFormat(zone))) || new Set([spec.zone,...spec.otherZones]).size!==spec.otherZones.length+1)) return false;
        return ['12h','24h'].includes(spec.hourStyle ?? '24h');
      } catch { return false; }
    case 'note':
      return text(spec.text, 16000);
    case 'link':
      return isWebURL(spec.url);
    default:
      return false;
  }
}

// Copy only fields owned by this card type; model output cannot supply runtime state.
export function normalizeSpec(spec) {
  if (!validSpec(spec)) throw new Error('The request did not give this card valid details.');
  const card = { kind: spec.kind };
  if (spec.reminder) {
    const {label,condition,value,message,delivery,intensity} = spec.reminder;
    card.reminder = {label,condition,message,delivery,...(intensity?{intensity}:{}),...(condition === 'changed' ? {} : {value})};
  }
  if (spec.title) card.title = spec.title.trim();
  switch (card.kind) {
    case 'document':
      card.filename=spec.filename;
      if(typeof spec.code==='string') card.code=spec.code;
      else if(typeof spec.content==='string') card.content=spec.content;
      break;
    case 'weather': case 'data': Object.assign(card, normalizeLive(spec)); break;
    case 'calendar': card.event = normalizeCalendarEvent(spec.event); break;
    case 'browser': card.url = browserURL(spec.url); break;
    case 'timer': card.durationMs = spec.durationMs; break;
    case 'bill': Object.assign(card, { amount: spec.amount, people: spec.people, currency: spec.currency }); break;
    case 'currency': Object.assign(card, { amount: spec.amount, from: spec.from, to: spec.to }); break;
    case 'workspace': return workspaceSpec(spec);
    case 'calculator':
      card.inputs = spec.inputs.map(({ id, label, value, unit }) => ({ id, label, value, unit: unit || '' }));
      card.results = spec.results.map(({ label, tokens, unit }) => ({ label, tokens: [...tokens], unit: unit || '' }));
      break;
    case 'clock': Object.assign(card,{zone:spec.zone,hourStyle:spec.hourStyle ?? '24h',...(spec.otherZones?.length ? {otherZones:[...spec.otherZones]} : {})}); break;
    case 'music': Object.assign(card, { query: (spec.query || '').trim(), url: spec.url || '' }); break;
    case 'note': card.text = spec.text.trim(); break;
    case 'link': card.url = spec.url; break;
  }
  return card;
}

function baseTitle(spec) {
  if(spec.kind==='document') return spec.filename;
  if (spec.title) return spec.title;
  switch (spec.kind) {
    case 'weather': return spec.city + ' weather';
    case 'calendar': return spec.event.title;
    case 'browser': return new URL(spec.url).hostname;
    case 'timer': return 'Timer';
    case 'bill': return 'Shared bill';
    case 'currency': return spec.from + ' → ' + spec.to;
    case 'clock': return spec.zone.split('/').at(-1).replaceAll('_', ' ');
    case 'music': return spec.query || (isWebURL(spec.url) ? new URL(spec.url).hostname : 'Audio');
    case 'note': return spec.text.split('\n')[0];
    case 'link': return new URL(spec.url).hostname;
  }
}

export function uniqueTitle(raw, existingTasks) {
  const name = raw.trim().slice(0, 80).replace(/[\uD800-\uDBFF]$/, '');
  const names = new Set(existingTasks.map(task => task.title.toLowerCase()));
  let title = name;
  // Put the instance number first so names remain distinct in a narrow capsule.
  for (let number = 2; names.has(title.toLowerCase()); number++) title = number + '. ' + name;
  return title;
}

export function createTask(spec, prompt, existingTasks = [], now = Date.now()) {
  const card = normalizeSpec(spec);
  if (!text(prompt, 16000)) throw new Error('Enter a request of up to 16,000 characters.');
  const title = uniqueTitle(baseTitle(card), existingTasks);
  const task = { ...card, id: crypto.randomUUID(), title, prompt };
  if (card.kind === 'calendar' || card.kind === 'browser') task.receipt = spec.receipt;
  if(card.kind==='document') {task.workFile=spec.workFile;delete task.content;delete task.code;}
  if (liveKind(card.kind)) task.snapshot = spec.snapshot;
  if (card.kind === 'timer') {
    task.deadline = now + card.durationMs;
    task.remainingMs = card.durationMs;
  }
  if (card.kind === 'currency') {
    if (!validQuote(spec.quote, card.from, card.to)) throw new Error('Fetch a reference rate for this currency pair.');
    const { from, to, rate, date } = spec.quote;
    task.quote = { from, to, rate, date };
  }
  if (!validateTask(task)) throw new Error('These details exceed the supported range.');
  return task;
}

export function validateTask(task) {
  if (!validSpec(task) || !UUID.test(task.id) || !text(task.prompt, 16000) || !text(task.title, 100)) return false;
  if (task.notice !== undefined && (typeof task.notice?.message !== 'string' || !Number.isSafeInteger(task.notice.at))) return false;
  if(task.kind==='music') {
    const queue=task.musicQueue, settings=task.playerSettings;
    const tracks=(items,max)=>Array.isArray(items) && items.length<=max && items.every(t=>t && text(t.title,100) && musicURL(t.url));
    return (queue===undefined || (queue && tracks(queue.previous,30) && tracks(queue.upcoming,50))) &&
      (settings===undefined || (settings && Number.isFinite(settings.volume) && settings.volume>=0 && settings.volume<=1 &&
        typeof settings.loop==='boolean' && typeof settings.muted==='boolean')) &&
      (task.musicSelection===undefined || UUID.test(task.musicSelection));
  }
  if(task.kind==='document') return validWorkFile(task.workFile) && task.filename===task.workFile.name;
  if (liveKind(task.kind)) return validSnapshot(task);
  if (task.kind === 'calendar') return validCalendarReceipt(task.receipt, task.event);
  if (task.kind === 'browser') return validBrowserReceipt(task.receipt);
  if (task.kind === 'currency') return validQuote(task.quote, task.from, task.to) && Number.isFinite(task.amount * task.quote.rate);
  if (task.kind !== 'timer') return true;
  if (task.timerHistory !== undefined && (!Array.isArray(task.timerHistory) || task.timerHistory.length>100 ||
      !task.timerHistory.every(e=>e && Number.isSafeInteger(e.at) && text(e.title,100) && ['Time is up','Stopped'].includes(e.state)))) return false;
  return Number.isSafeInteger(task.remainingMs) && task.remainingMs >= 0 && task.remainingMs <= task.durationMs
    && (task.deadline === null || (Number.isSafeInteger(task.deadline) && Math.abs(task.deadline) <= 8.64e15));
}

export function remainingMs(task, now = Date.now()) {
  return task.deadline === null ? task.remainingMs : Math.max(0, Math.min(task.durationMs, task.deadline - now));
}

export function nextClockEnd(input, now = Date.now()) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(input);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return NaN;
  const end = new Date(now);
  end.setHours(Number(match[1]),Number(match[2]),0,0);
  if (end.getTime() <= now) end.setDate(end.getDate()+1);
  return end.getTime();
}

export function timerChange(task, action, now = Date.now()) {
  if (!task || task.kind !== 'timer') throw Error('Choose a timer.');
  if (action === 'restart') return {...task,deadline:now+task.durationMs,remainingMs:task.durationMs,timerNotice:false};
  const left = remainingMs(task,now);
  if (action === 'addMinute') {
    if (!left || task.durationMs + 60000 > 604800000) return task;
    return {...task,durationMs:task.durationMs+60000,deadline:task.deadline === null ? null : task.deadline+60000,
      remainingMs:left+60000};
  }
  if (action !== 'stop' && action !== 'finish') throw Error('Choose a timer action.');
  if (task.deadline === null && task.remainingMs === 0) return task;
  const event = {at:action === 'finish' ? task.deadline ?? now : now,title:task.title,state:action === 'finish' ? 'Time is up' : 'Stopped'};
  const timerHistory = [...(task.timerHistory || []).slice(-99),event];
  return {...task,deadline:null,remainingMs:0,timerHistory,timerNotice:action === 'finish'};
}

export function toggleTimer(task, now = Date.now()) {
  const left = remainingMs(task, now);
  if (task.deadline !== null && left > 0) return { ...task, deadline: null, remainingMs: left };
  const duration = left || task.durationMs;
  return { ...task, deadline: now + duration, remainingMs: duration, timerNotice:false };
}

export function taskValue(task, now = Date.now()) {
  switch (task.kind) {
    case 'weather': case 'data': return task.snapshot.readings[0].value;
    case 'calendar': return calendarValue(task);
    case 'browser': return browserValue(task);
    case 'timer': {
      const seconds = Math.ceil(remainingMs(task, now) / 1000);
      const minutes = Math.floor(seconds / 60);
      const hours = Math.floor(minutes / 60);
      const pad = n => String(n).padStart(2, '0');
      return (hours ? hours + ':' + pad(minutes % 60) : String(minutes)) + ':' + pad(seconds % 60);
    }
    case 'bill': {
      const options = task.currency ? { style: 'currency', currency: task.currency } : { maximumFractionDigits: 2 };
      return new Intl.NumberFormat(undefined, options).format(task.amount / task.people);
    }
    case 'clock': return clockFormat(task.zone,task.hourStyle).format(now);
    case 'currency': return new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      .format(task.amount * task.quote.rate) + ' ' + task.to;
    case 'workspace': return workspaceValue(task);
    case 'calculator': return formatReading(evaluateCalculator(task)[0]);
    case 'document': return task.workFile.bytes < 1024 ? task.workFile.bytes + ' B' : Math.ceil(task.workFile.bytes/1024) + ' KB';
    case 'note': return task.text;
    case 'music': return task.query || (isWebURL(task.url) ? new URL(task.url).hostname : 'Audio file');
    case 'link': return new URL(task.url).hostname;
  }
}

export function reminderValue(task) {
  const rule = task?.reminder;
  if (!rule) return;
  if (liveKind(task.kind)) return task.snapshot?.readings.find(row=>row.label===rule.label)?.raw;
  if (task.kind==='calculator') return evaluateCalculator(task).find(row=>row.label===rule.label)?.value;
  if (task.kind==='currency' && rule.label==='Rate') return task.quote.rate;
}

const words = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const digits = '零一二三四五六七八九';
const chineseNumber = /^(?:[一二两三四五六七八九]?百(?:零?[一二两三四五六七八九](?:十[一二三四五六七八九]?)?)?|[一二两三四五六七八九]?十[一二三四五六七八九]?|[零一二两三四五六七八九]|半)$/u;
function numberValue(source) {
  const raw = source.toLowerCase().replaceAll(',', '').trim();
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  const small = words.indexOf(raw);
  if (small >= 0) return small;
  const [decade, unit, excess] = raw.split(/[\s-]+/);
  if (!excess && tens.includes(decade) && (!unit || words.slice(1, 10).includes(unit))) {
    return (tens.indexOf(decade) + 2) * 10 + (unit ? words.indexOf(unit) : 0);
  }
  if (!chineseNumber.test(raw)) return NaN;
  if (raw === '半') return 0.5;
  let result = 0, pending = 0;
  for (const char of raw.replaceAll('两', '二')) {
    if (char === '百' || char === '十') {
      result += (pending || 1) * (char === '百' ? 100 : 10);
      pending = 0;
    } else pending = digits.indexOf(char);
  }
  return result + pending;
}

const numberPattern = '(?:\\d+(?:,\\d{3})*(?:\\.\\d+)?|[零一二两三四五六七八九十百半]+|(?:' +
  tens.join('|') + ')(?:[- ](?:' + words.slice(1, 10).join('|') + '))?|' + words.join('|') + ')';
const timeUnit = '(?:milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|毫秒|秒钟?|分钟|分|小时|钟头)';
const unitMs = unit => /^(?:ms|milli|毫)/i.test(unit) ? 1 : /^(?:s|秒)/i.test(unit) ? 1000
  : /^(?:h|小时|钟头)/i.test(unit) ? 3600000 : 60000;

function parseTimer(request) {
  // Strip only an entire supported command; an unrelated time mention isn't a timer.
  let name, duration;
  const match = request.match(/^(?:set|start|create)\s+(?:(?:a|an|the)\s+)?(.+)$/i);
  const phrase = match ? match[1] : request;
  const english = phrase.match(/^(?:(.+?)\s+)?(?:timer|countdown)(?:\s+for)?\s+(.+)$/i);
  const reversed = phrase.match(/^(.+?)\s+(?:timer|countdown)$/i);
  const chinesePhrase = phrase.replace(/^(?:请|帮我|给我)?\s*(?:设置|设|开始|来)(?:一?个)?\s*/u, '');
  const chinese = chinesePhrase.match(/^(.*?)\s*(?:倒计时|计时器|番茄钟)\s*(.+)$/u);
  const after = phrase.match(/^(.+?)后提醒我(.+)$/u);
  if (english?.[1] && !match) return null;
  if (english || chinese) [, name, duration] = english || chinese;
  else if (after) [, duration, name] = after;
  else if (reversed) {
    const split = reversed[1].match(new RegExp('^(' + numberPattern + '[- ]*' + timeUnit + ')(?:\\s+(.+))?$', 'i'));
    if (!split) return null;
    [, duration, name] = split;
  } else if (/(?:倒计时|计时器|番茄钟)$/u.test(chinesePhrase)) {
    duration = chinesePhrase.replace(/(?:的)?(?:倒计时|计时器|番茄钟)$/u, '');
  } else return null;

  const suffix = duration.match(/^(.+?)\s+(?:called|named|for)\s+(.+)$/i);
  if (suffix) [, duration, name] = suffix;
  const clock = /^(?:until |at )?(\d{1,2}:\d{2})$/i.exec(duration.trim());
  if (clock) {
    const now = Date.now(), durationMs = nextClockEnd(clock[1],now)-now;
    if (Number.isSafeInteger(durationMs) && durationMs>0) return {kind:'timer',durationMs,...(name?.trim()?{title:name.trim()}:{})};
  }
  const parts = duration.trim().matchAll(new RegExp('(' + numberPattern + ')[\\s-]*(' + timeUnit + ')', 'gi'));
  let end = 0, ms = 0;
  for (const part of parts) {
    if (!/^(?:\s*(?:and|和|又)?\s*)$/i.test(duration.trim().slice(end, part.index))) return null;
    ms += numberValue(part[1]) * unitMs(part[2]);
    end = part.index + part[0].length;
  }
  if (!end || duration.trim().slice(end).trim()) return null;
  const card = { kind: 'timer', durationMs: ms };
  if (name?.trim()) card.title = name.trim();
  return validSpec(card) ? card : null;
}

const moneyUnits = new Map(Object.entries({
  'HK$': 'HKD', '港元': 'HKD', '港币': 'HKD', '元': 'CNY', '人民币': 'CNY', 'RMB': 'CNY',
  '￥': 'CNY', '美元': 'USD', 'US$': 'USD', '$': 'USD', '英镑': 'GBP', '£': 'GBP',
  '欧元': 'EUR', '€': 'EUR', '日元': 'JPY', 'JP¥': 'JPY', '¥': 'JPY',
}));
const moneyToken = '(?:HK\\$|US\\$|JP¥|[A-Za-z]{3}|人民币|港元|港币|美元|欧元|英镑|日元|元|[¥￥£€$])';
const money = new RegExp('^(?:(' + moneyToken + ')\\s*)?(' + numberPattern + ')(?:\\s*(' + moneyToken + '))?$', 'i');
const englishBill = new RegExp('^split\\s+(.+?)\\s+(?:among|between|by|across|for)\\s+(' + numberPattern + ')(?:\\s+(?:people|persons|friends|ways))?$', 'i');
const chineseBill = new RegExp('^(?:平摊|分摊|分账)?\\s*(.+?)\\s*[,，、]?\\s*(?:[由给]|除以)?\\s*(' + numberPattern + ')\\s*(?:个?)人\\s*(?:平摊|分摊|均摊|分账|分)?$', 'i');
function parseBill(request) {
  let split = request.match(englishBill);
  if (!split && /平摊|分摊|均摊|分账/.test(request)) split = request.match(chineseBill);
  if (!split) return null;
  const amountMatch = split[1].trim().match(money);
  if (!amountMatch || (amountMatch[1] && amountMatch[3])) return null;
  const unit = (amountMatch[1] || amountMatch[3] || '').toUpperCase();
  const card = { kind: 'bill', amount: numberValue(amountMatch[2]), currency: moneyUnits.get(unit) ?? unit, people: numberValue(split[2]) };
  return validSpec(card) ? card : null;
}

const currencyAliases = new Map([...moneyUnits, ...Object.entries({
  '英镑': 'GBP', '澳元': 'AUD', '澳币': 'AUD', '加元': 'CAD', '加币': 'CAD',
  '瑞士法郎': 'CHF', '瑞郎': 'CHF', '新加坡元': 'SGD', '新币': 'SGD', '韩元': 'KRW', '印度卢比': 'INR',
  'US DOLLARS': 'USD', 'HONG KONG DOLLARS': 'HKD', 'EUROS': 'EUR', 'EURO': 'EUR', 'YUAN': 'CNY', 'YEN': 'JPY',
  'POUNDS': 'GBP', 'CANADIAN DOLLARS': 'CAD', 'AUSTRALIAN DOLLARS': 'AUD', 'SWISS FRANCS': 'CHF',
  'SINGAPORE DOLLARS': 'SGD', 'WON': 'KRW', 'RUPEES': 'INR',
})]);
const currencyName = name => currencyAliases.get(name.toUpperCase().trim()) || name.toUpperCase().trim();
const amountThenCurrency = new RegExp('^(' + numberPattern + ')\\s*(.+)$', 'i');
const currencyThenAmount = new RegExp('^(.+?)\\s*(' + numberPattern + ')$', 'i');
function parseCurrency(request) {
  const sentence = request.replace(/^(?:(?:convert|exchange)\s+|[把将]\s*)/i, '');
  const pair = sentence.match(/^(.+?)\s*(?:\b(?:into|to)\b|换算成|转换为|兑换成?|换[成为]|兑|折合)\s*(.+)$/iu);
  if (!pair) return null;
  const after = pair[1].trim().match(amountThenCurrency);
  const before = !after && pair[1].trim().match(currencyThenAmount);
  if (!after && !before) return null;
  const card = { kind: 'currency', amount: numberValue(after ? after[1] : before[2]),
    from: currencyName(after ? after[2] : before[1]), to: currencyName(pair[2]) };
  return validSpec(card) ? card : null;
}

const zones = new Map(Object.entries({
  utc: 'UTC', gmt: 'UTC', london: 'Europe/London', '伦敦': 'Europe/London',
  'new york': 'America/New_York', '纽约': 'America/New_York', 'los angeles': 'America/Los_Angeles',
  '洛杉矶': 'America/Los_Angeles', 'san francisco': 'America/Los_Angeles', '旧金山': 'America/Los_Angeles',
  'hong kong': 'Asia/Hong_Kong', '香港': 'Asia/Hong_Kong', beijing: 'Asia/Shanghai', '北京': 'Asia/Shanghai',
  shanghai: 'Asia/Shanghai', '上海': 'Asia/Shanghai', tokyo: 'Asia/Tokyo', '东京': 'Asia/Tokyo',
  paris: 'Europe/Paris', '巴黎': 'Europe/Paris', singapore: 'Asia/Singapore', '新加坡': 'Asia/Singapore',
  sydney: 'Australia/Sydney', '悉尼': 'Australia/Sydney', berlin: 'Europe/Berlin', '柏林': 'Europe/Berlin',
}));
function parseClock(request) {
  const timeFormat=request.match(/(?:\s+(?:in|using)\s+|\s*[,，]\s*(?:用|以)?|\s*(?:用|以))\s*(12|24)[\s-]*(?:hours?|h|小时)(?:\s*(?:time|format|制|显示))?$/iu);
  if(timeFormat) {
    const base=parseClock(request.slice(0,timeFormat.index).trim());
    return base && {...base,hourStyle:timeFormat[1]+'h'};
  }
  if (/^(?:clock|local (?:time|clock)|what time is it|现在几点|本地时间|时钟)$/i.test(request)) {
    return { kind: 'clock', title: 'Local time', zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }
  const place = request.match(/^(?:what time is it in|time in|clock (?:in|for))\s+(.+)$/i)?.[1]
    || request.match(/^(.+?)\s+(?:clock|time)$/i)?.[1]
    || request.match(/^(.+?)(?:现在)?(?:几点|时间|时钟)$/u)?.[1];
  if (!place) return null;
  const places = place.split(/\s+(?:and|versus|vs\.?)\s+|[和与、]/iu);
  if (places.length>1) {
    const names=places.map(s=>s.trim());
    const [zone,...otherZones]=names.map(p=>zones.get(p.toLowerCase()) || p);
    const combined={kind:'clock',zone,otherZones,title:names.join(' / ')};
    return validSpec(combined)?combined:null;
  }
  const zone = zones.get(place.toLowerCase()) || place;
  const card = { kind: 'clock', zone, title: place.replace(/\b[a-z]/g, c => c.toUpperCase()) };
  return validSpec(card) ? card : null;
}

export function parseRequest(input) {
  if (!text(input, 16000)) return null;
  const request = input.trim().replace(/^(?:please\s+|请帮我|帮我|请)/i, '');
  const note = request.match(/^(?:note|remember|take a note|记下|记住|笔记|备忘)(?:\s*[:：]\s*|\s+|(?<=[\u4e00-\u9fff]))([\s\S]+)$/i);
  if (note?.[1].trim()) return { kind: 'note', text: note[1].trim() };
  if (/\b(?:and then|instead of|do not|don't|cancel|pause|stop|resume)\b|不要|别再|暂停|取消|停止|然后|再帮我/i.test(request)) return null;
  if (/\b(?:and|then)\s+(?:set|start|play|open|split|add|create|book|send)\b/i.test(request)) return null;
  const music = request.match(/^(?:play\s+|播放\s*|放一[首段]\s*|听(?:一首|\s+))(.+)$/i);
  if (music) {
    const source = music[1].trim();
    if (isWebURL(source)) return { kind: 'music', url: source };
    if (!text(source, 1000) || /^[a-z][a-z\d+.-]*:/i.test(source)) return null;
    if (/^(?:(?:a|the|some)\s+)?(?:game|chess|football|soccer|basketball|cards|poker|tennis)\b/i.test(source)) return null;
    return { kind: 'music', query: source };
  }
  const url = request.replace(/^(?:open\s+|打开\s*)/i, '');
  if (isWebURL(url)) return { kind: 'link', url };
  const command = request.replace(/[?!.。？！]+$/u, '').trim();
  return parseTimer(command) || parseBill(command) || parseCurrency(command) || parseClock(command) || parseWeather(command);
}
