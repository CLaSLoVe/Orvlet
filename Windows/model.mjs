import transport from './model-options.cjs';
import { normalizeSpec } from './core.mjs';
import { browserStartURL, hasBrowserAddress } from './browser-card.mjs';
import { normalizeCalendarEvent, wallMillis, wallTime } from './calendar-model.mjs';

const instructions = `Translate the user's request into exactly one JSON object for an Orvlet desktop card.
Supported kinds and required fields:
{"kind":"timer","durationMs":positive whole milliseconds}
{"kind":"bill","amount":nonnegative number,"people":positive whole number,"currency":ISO currency code or ""}
For a currency conversion use {"kind":"currency","amount":nonnegative number,"from":"USD","to":"CNY"}.
The host fetches a daily reference rate. Use two of USD EUR CNY HKD JPY GBP AUD CAD CHF SGD KRW INR.
Do not supply the rate or calculate the result. For a requested rate with no amount, use one unit of the source currency.
For other calculations, design an editable calculator. Supply a title, 1 to 12 inputs with the user's actual values,
and 1 to 8 labeled results. Each input ID is a unique lowercase identifier. Units are optional.
Write formulas as postfix token arrays containing input IDs, finite number literals, binary operators + - * / ^ min max,
and unary operators neg abs sqrt round ceil floor. For "a divided by b", write ["a","b","/"].
Example: {"kind":"calculator","title":"Reading time","inputs":[{"id":"pages","label":"Pages","value":60},{"id":"speed","label":"Reading speed","value":20,"unit":"pages/h"}],"results":[{"label":"Reading time","unit":"h","tokens":["pages","speed","/"]}]}
For a custom tracker, checklist, interactive form, chart, or tool that needs state or buttons, return {"kind":"workspace","title":"recognizable activity","fields":[{"key":"n","label":"Amount","type":"number"}],"outputs":[{"key":"reading","label":"Total","type":"value"}],"actions":[{"key":"add","label":"Add","code":"return {reading: state.reading+input.n}"}],"state":{"n":1,"reading":0},"compactKey":"reading","initialize":""}.
Fields support text, number, checkbox, select (string options), date, range (min/max). Supply a valid starting value for each field. Outputs support value, list (array), table (array of rows), bars and line (arrays of {label,value}). For computed fields initialize runs at creation and on input edits. Each action or initialize is pure JavaScript with only input and state, returning a JSON object of changed fields. No I/O or host APIs. Give only the controls required by the request. A follow-up edit preserves the selected task's field keys and values when possible.
Use each input in a result. Get current prices, rates or quotes only from the user. Do not invent missing parameters.
{"kind":"clock","zone":"IANA time zone","hourStyle":"12h or 24h","otherZones":["optional additional IANA comparison zones"]}
{"kind":"weather","city":"requested city","day":0,"unit":"C"} for current weather. Use day 1 for tomorrow or 2 for the day after tomorrow, unit F when requested. Ask which city if missing.
{"kind":"data","title":"recognizable object","url":"public HTTPS JSON API","fields":[{"label":"Value","pointer":"/key","unit":"optional unit"}]} for a refreshable public data card. Use 1–10 scalar fields addressed with RFC 6901 JSON pointers, primary field first. Use a documented credential-free endpoint; never invent a value. The host fetches and verifies actual data.
{"kind":"music","query":"a music search directly requested by the user"} or {"kind":"music","url":"exact URL supplied"}
{"kind":"document","filename":"name.txt","content":"finished document"} for requested UTF-8 .txt/.md/.csv/.json files. For attached file transforms or revising a saved document use {"kind":"document","filename":"name.txt","code":"return {content: ...};"} instead. code is a pure local JavaScript function body: input.files maps the exact [file-...] handles in the request to UTF-8 text; input.previous is the current selected document text. No network, filesystem, or imports. Read/transform those inputs locally; never guess their contents.
{"kind":"note","text":"verbatim excerpt the user wants to keep"}
{"kind":"link","url":"exact web URL supplied by the user"}
{"kind":"calendar","title":"event name","event":{"title":"event name","start":"YYYY-MM-DDTHH:mm:ss","end":"YYYY-MM-DDTHH:mm:ss","timeZone":"IANA timezone","calendar":"explicit calendar name only","eventType":"meeting","location":"optional","notes":"optional","allDay":false}}. Only create or change a calendar entry when requested or the human provides an event to add. Resolve relative dates from the supplied clock. Use the requested calendar and timezone. Omit unspecified calendar. Do not invent dates. Meetings, lectures, seminars may omit the end.
{"kind":"browser","title":"task name","url":"user's explicit starting address, otherwise omit"}. Use for inspecting, searching or interacting with websites. The host opens and verifies the actual source.
For changing weather or public API data add refreshSeconds from 15 through 86400 if ongoing monitoring was requested. For a requested notification attach reminder:{label,condition:"equals|atLeast|atMost|changed",value,message,delivery:"brief|soundOnly|untilAcknowledged|whileCondition"} to a data, weather, calculator or currency card. label is the exact saved reading/result label, "Rate" for currency. Use a numeric threshold for atLeast/atMost, a string for equals and omit value for changed. Initial observation is a baseline. whileCondition requires equals/atLeast/atMost. Keep the planned refresh for monitored readings.
For questions about an existing calendar event or the last observed result of a selected browser card, return {"kind":"inspect"}. The host reads the calendar or shows the dated browser receipt. Use a browser task for a new lookup.
For a clear follow-up to a listed candidate, return {"kind":"continue","candidate":"task_N"} to load its scoped history. An explicitly selected task already owns the request. Use its current fields and relevant memory to interpret changes. For preserving an instruction or answering from the selected task's supplied history, return {"kind":"reply","text":"brief reply in the user's language"}. For operating an existing timer/player return {"kind":"control","action":"pause|resume|restart|refresh"} with the appropriate single action. If a necessary detail is missing, return {"kind":"clarify","text":"a specific question"}.
Each card may have a short, recognizable "title" in the user's language. Prefer the name of the activity or object.
Use only data supplied by the user and locally calculable quantities. Use only the supported card schemas. Put local calculation code only in the workspace or document fields specified above.
For live facts use weather, public data, the browser or a supported rate. For unsupported external actions return {"kind":"unsupported"}.
You cannot search, play music, run programs or verify external actions. Never claim to have performed them.`;

export function normalizeEndpoint(value, protocol='auto', options={}) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a valid model endpoint.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))
      || url.username || url.password || (url.search && (!options.exactURL || [...url.searchParams.keys()].some(k=>/key|token|secret|pass|signature/i.test(k)))) || url.hash) {
    throw new Error('Use an HTTPS endpoint, or HTTP on localhost, without URL credentials or query parameters.');
  }
  if(options.exactURL) return url.href;
  const path = url.pathname.replace(/\/+$/, '') || '/v1';
  if (/\/(?:responses|messages|chat\/completions)$/.test(path)) {
    url.pathname = path;
  } else {
    url.pathname = path + (protocol==='messages' ? '/messages' : protocol==='responses' || (protocol==='auto' && url.hostname === 'api.openai.com') ? '/responses' : '/chat/completions');
  }
  return url.href;
}

function getCard(result, prompt, options) {
  if (result?.kind === 'clarify' && typeof result.text === 'string') throw new Error(result.text.slice(0, 500));
  if (result?.kind==='reuse' && options.methods?.some(m=>m.id===result.id))
    return {kind:'reuse',id:result.id,values:result.values};
  if (result?.kind === 'continue' && options.candidates?.some(c => c.ref === result.candidate && c.availability !== 'archived')) {
    return { kind: 'continue', candidate: result.candidate };
  }
  if (result?.kind === 'inspect' && ['calendar','browser'].includes(options.current?.kind)) return { kind: 'inspect' };
  if (options.current && result?.kind === 'reply' && typeof result.text === 'string' && result.text.trim()) {
    return { kind: 'reply', text: result.text.trim().slice(0, 4000) };
  }
  if (options.current && result?.kind === 'control' && ['pause','resume','restart','refresh'].includes(result.action)) {
    return { kind: 'control', action: result.action };
  }
  if (result?.kind === 'browser') {
    result = { ...result, url: options.sourceURL && !hasBrowserAddress(prompt) && !/https?:\/\//i.test(prompt)
      ? options.sourceURL : browserStartURL(prompt, result.url) };
  }
  if (result?.kind === 'calendar' && options.previousCalendar && result.event) {
    const previous = options.previousCalendar;
    const event = { ...previous, ...result.event };
    // Moving the start without an explicit end preserves the original duration.
    if (typeof event.start === 'string' && event.start !== previous.start && !Object.hasOwn(result.event,'end') && event.allDay === previous.allDay) {
      const zone = event.allDay ? 'UTC' : event.timeZone;
      const oldZone = previous.allDay ? 'UTC' : previous.timeZone;
      const start = event.start.length === 10 ? event.start + 'T00:00:00' : event.start.length === 16 ? event.start + ':00' : event.start;
      const duration = wallMillis(previous.end,oldZone) - wallMillis(previous.start,oldZone);
      event.end = wallTime(wallMillis(start,zone) + duration,zone);
    }
    result = { ...result, event };
  }
  if (result?.kind === 'calendar') result = { ...result, event: normalizeCalendarEvent(result.event) };
  if (result?.kind === 'unsupported') {
    throw new Error('This request needs a capability Orvlet could not identify. Try specifying the source or the action.');
  }
  const card = normalizeSpec(result);
  if (card.kind !== 'browser' && card.url && card.url !== options.current?.url && (!/^https?:\/\//i.test(card.url) || !prompt.includes(card.url))) {
    throw new Error('Include the exact web address in your request.');
  }
  if (card.kind === 'note' && !options.current && !prompt.includes(card.text)) {
    throw new Error('Include the text you want to keep in the note.');
  }
  return card;
}

async function readResponse(response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new Error('The model response was too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('The model endpoint returned unreadable data.');
  }
}

export async function askJSON({ endpoint, model, key, protocol, ultrafast, options:rawOptions, headers:extraHeaders }, instructions, payload, signal) {
  const prompt = typeof payload === 'string' ? payload : JSON.stringify(payload);
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 100000) {
    throw new Error('The model input exceeds the supported length.');
  }
  if (!endpoint?.trim() || !model?.trim()) {
    throw new Error('For this request, set a model endpoint and model name in Settings.');
  }
  if ((key && prompt.includes(key)) || /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[a-zA-Z0-9_-]{16,}|\bBearer\s+[\w.=-]{12,}|(?:password|api[_ -]?key|密码|密钥)\s*[:=：]\s*\S+|[?&#](?:access_token|refresh_token|token|sessionid|signature|sig|secret|code)=[^&\s"]+|https?:\/\/[^\/\s"@]+:[^\/\s"@]+@/i.test(prompt)) {
    throw new Error('Remove your API key or credentials from the task request.');
  }
  const opts=transport.options(rawOptions);
  const target = normalizeEndpoint(endpoint,protocol,opts);
  const responses = protocol==='responses' || (protocol!=='messages'&&protocol!=='chat'&&new URL(target).pathname.endsWith('/responses'));
  const messages = protocol==='messages' || (protocol!=='responses'&&protocol!=='chat'&&new URL(target).pathname.endsWith('/messages'));
  const body = messages ? {model,max_tokens:4096,system:instructions,messages:[{role:'user',content:prompt}]} : responses
    ? { model, instructions, input: prompt, store: false }
    : { model, messages: [{ role: 'system', content: instructions }, { role: 'user', content: prompt }] };
  Object.assign(body,opts.parameters);
  if(opts.maxTokens) body[responses?'max_output_tokens':'max_tokens']=opts.maxTokens;
  if(opts.temperature!==undefined) body.temperature=opts.temperature;
  const headers={'Content-Type':'application/json'};
  if(messages) headers['anthropic-version']='2023-06-01';
  if(key && opts.authentication!=='none') {
    if(opts.authentication==='custom') headers[opts.authHeader]=opts.authPrefix+key;
    else if(messages && opts.authentication==='auto') headers['x-api-key']=key;
    else headers.Authorization='Bearer '+key;
  }
  for(const [name,value] of Object.entries(transport.headers(extraHeaders))) headers[name]=value.replaceAll('${API_KEY}',()=>key||'');
  if (ultrafast && new URL(target).origin === 'https://api.openai.com' && responses) body.service_tier = 'ultrafast';
  let response;
  try {
    response = await fetch(target, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(Math.round((opts.timeout||90)*1000))]) : AbortSignal.timeout(Math.round((opts.timeout||90)*1000)),
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error.name === 'TimeoutError') throw new Error('The model request timed out.');
    throw new Error('Could not reach the configured model endpoint.');
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('The model endpoint returned HTTP ' + response.status + '. Check the connection in Settings.');
  }
  const data = await readResponse(response);
  const content = messages ? data.content?.filter(x=>x.type==='text').map(x=>x.text).join('') : responses
    ? data.output?.filter(item => item.type === 'message').flatMap(item => item.content || [])
      .filter(item => item.type === 'output_text').map(item => item.text).join('')
    : data.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('The model returned no card.');
  try { return JSON.parse(content); }
  catch { throw new Error('The model returned invalid JSON. Try rephrasing the request.'); }
}

export async function planRequest(prompt, config, options = {}) {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 16000) throw new Error('Enter a request of up to 16,000 characters.');
  const { current, memory, candidates, family, clock, signal, methods, presentation } = options;
  const payload = current || memory || candidates?.length || family || clock || methods?.length || presentation?.length
    ? { request: prompt, current, memory, candidates, family, clock, methods, presentation }
    : prompt;
  let guidance=instructions;
  if(presentation?.length) guidance+='\nSaved presentation defaults are user preferences. Apply only matching subjects to card layout, reading order, fields or controls. Explicit current instructions take priority. Defaults never authorize external actions or select a task. Reuse a design only if it fulfills the current defaults.';
  if(config.interfaceLanguage) guidance+='\nUse this language for generated interface labels: '+JSON.stringify(config.interfaceLanguage);
  if(methods?.length) guidance+='\nWhen a saved method exactly fits a new request, return {"kind":"reuse","id":"listed method ID","values":{"field key":"fresh typed value"}}. Supply every field using this request. Never infer private or previous values. For a different tool design use its normal card kind.';
  return getCard(await askJSON(config,guidance,payload,signal),prompt,options);
}
