// The renderer can describe a data card and display a saved reading. Network
// access lives in the main process and is independent of the browser profile.
const smallText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
export const liveKind = kind => kind === 'weather' || kind === 'data';

export function publicURL(raw) {
  if (!smallText(raw, 2000) || /[\s\\]/u.test(raw)) throw Error('Enter a public HTTPS data address.');
  const u = new URL(raw);
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.hash || !u.hostname.includes('.') ||
      /[:\[\]]|^[\d.]+$|\.(?:local|localhost|internal|test|invalid)\.?$/i.test(u.hostname) ||
      [...u.searchParams.keys()].some(k => /^(key|api_?key|(?:access_)?token|password|secret|authorization)$/i.test(k))) {
    throw Error('Use a public HTTPS data source without credentials.');
  }
  return u.href;
}

export function validLiveSpec(card) {
  if (card.refreshSeconds !== undefined && (!Number.isFinite(card.refreshSeconds) || card.refreshSeconds < 15 || card.refreshSeconds > 86400)) return false;
  if (card.kind === 'weather') return smallText(card.city, 100) && !/[/?#\\\x00-\x1f]/u.test(card.city)
    && [0,1,2].includes(card.day ?? 0) && ['C','F'].includes(card.unit ?? 'C');
  if (card.kind !== 'data' || !smallText(card.title,100)) return false;
  try { publicURL(card.url); } catch { return false; }
  return Array.isArray(card.fields) && card.fields.length > 0 && card.fields.length <= 10 &&
    card.fields.every(f => f && smallText(f.label,80) && typeof f.pointer === 'string' && f.pointer.length <= 300 &&
      (f.pointer === '' || f.pointer.startsWith('/')) && !/~(?![01])/u.test(f.pointer) &&
      (f.unit === undefined || typeof f.unit === 'string' && f.unit.length <= 24));
}

export function liveSource(card) {
  return card.kind === 'weather' ? 'https://wttr.in/' + encodeURIComponent(card.city.trim()) + '?format=j1' : publicURL(card.url);
}

export function normalizeLive(card) {
  const interval = card.refreshSeconds === undefined ? {} : {refreshSeconds:card.refreshSeconds};
  if (card.kind === 'weather') return { ...interval,city:card.city.trim(), day:card.day ?? 0, unit:card.unit ?? 'C' };
  return { ...interval,url:publicURL(card.url), fields:card.fields.map(({label,pointer,unit}) => ({label,pointer,...(unit ? {unit} : {})})) };
}

export function parseWeather(prompt) {
  const temperature=prompt.match(/(?:\s+in\s+|\s*[,，]\s*(?:用|以|显示为)?|\s*(?:用|以|显示为))(?:(?:degrees?\s+)?(fahrenheit|celsius|centigrade)|°([FC])|(华氏|摄氏)(?:度)?)(?:显示)?$/iu);
  if(temperature)prompt=prompt.slice(0,temperature.index).trim();
  let place = prompt.match(/^(?:(?:what(?:'s| is) (?:the )?)?(?:weather|forecast)(?: forecast)? (?:in|for) )(.+)$/i)?.[1]
    || prompt.match(/^(.+?)\s+(?:weather|forecast)(?:\s+(?:today|tomorrow))?$/i)?.[1]
    || prompt.match(/^(?:查询|看看|查一下)?(.{1,60}?)(?:的)?(?:天气|气温)(?:怎么样|如何|预报)?$/u)?.[1];
  if (!place) return null;
  const day = /day after tomorrow|in two days|后天/iu.test(prompt) ? 2 : /tomorrow|明天/iu.test(prompt) ? 1 : 0;
  place = place.replace(/\b(?:the day after tomorrow|day after tomorrow|tomorrow|today|in two days)\b|后天|明天|今天/giu,'').replace(/的$/u,'').trim();
  const card = {kind:'weather',city:place,day,unit:/fahrenheit|°F|华氏/iu.test(temperature?.[0]||'')?'F':'C'};
  return validLiveSpec(card) ? card : null;
}

export function readSnapshot(card, body, observedAt = Date.now()) {
  let readings;
  let date = '';
  if (card.kind === 'weather') {
    const forecast = body?.weather?.[card.day];
    const current = body?.current_condition?.[0];
    date = forecast?.date;
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || !forecast) throw Error('The source did not provide this forecast.');
    const temp = card.day ? forecast['maxtemp' + card.unit] : current?.['temp_' + card.unit];
    const degree = ' °' + card.unit;
    const temperature = v => {
      if ((typeof v !== 'number' && !smallText(v,15)) || !Number.isFinite(Number(v))) throw Error('The source did not report a temperature.');
      return String(Number(v)) + degree;
    };
    readings = [{label:card.day ? 'High' : 'Temperature', value:temperature(temp)}];
    if (!card.day) readings.push({label:'High',value:temperature(forecast['maxtemp' + card.unit])});
    readings.push({label:'Low',value:temperature(forecast['mintemp' + card.unit])});
    const condition = (card.day ? forecast.hourly?.[4] : current)?.weatherDesc?.[0]?.value;
    if (smallText(condition,100)) readings.push({label:'Conditions',value:condition.trim()});
  } else {
    readings = card.fields.map(({label,pointer,unit}) => {
      let value = body;
      for (const part of pointer === '' ? [] : pointer.slice(1).split('/')) {
        const key = part.replaceAll('~1','/').replaceAll('~0','~');
        if (!value || typeof value !== 'object' || !Object.hasOwn(value,key)) throw Error('The data source did not return ' + label + '.');
        value = value[key];
      }
      if (!(typeof value === 'boolean' || Number.isFinite(value) || smallText(value,1000))) throw Error('The source has no readable value for ' + label + '.');
      return {label,raw:value,value:String(value) + (unit ? ' ' + unit : '')};
    });
  }
  if (card.kind==='weather') {
    for (const reading of readings) reading.raw = reading.value.endsWith(' °'+card.unit) ? Number.parseFloat(reading.value) : reading.value;
  }
  return {source:liveSource(card), observedAt, date, readings};
}

export function validSnapshot(card) {
  const v = card.snapshot;
  return v && v.source === liveSource(card) && Number.isSafeInteger(v.observedAt) && v.observedAt > 0 &&
    Array.isArray(v.readings) && v.readings.length > 0 && v.readings.length <= 10 &&
    v.readings.every(r=>smallText(r?.label,80) && smallText(r.value,1050));
}
