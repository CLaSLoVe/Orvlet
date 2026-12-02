const secretQuery = /^(?:access_token|id_token|refresh_token|token|session(?:id)?|sid|code|password|passwd|api[_-]?key|secret|auth|credential|signature|sig|x-amz-.+)$/i;
const addressTokens = /https?:\/\/[^\s<>"'，。！？；、）】]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?<![a-z0-9_.@\/:\\-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})(?![a-z0-9_@-]|\.[a-z0-9])(?::\d{1,5})?(?:[/?#][^\s<>"'，。！？；、）】]*)?/gi;
const unsafeScheme = /\b(?:[a-z][\w+.-]*:\/\/|(?:javascript|data|file|mailto|vbscript|blob):)/ig;
const privateText = /(?:-----BEGIN|\bBearer\s|\bsk-[\w-]{12,}|\b(?:password|api[ _-]?key|token|secret|SSN|passport|private|otp|pin|cookie|medical|diagnosis|salary|verification code)\b|[\w.+-]+@[\w.-]+\.[a-z]+|\d{7,}|密码|口令|验证码|驗證碼|身份证|密钥|银行卡|病历|薪资|私密)/i;
function address(raw) {
  const value = raw.replace(/[.,;!?)]+$/, '');
  if (/^https?:\/\//i.test(value)) return browserURL(value);
  if (value.includes('@')) return null;
  // Avoid interpreting filenames from the user's instructions as websites.
  if (/\.(?:pdf|docx?|xlsx?|pptx?|txt|csv|json|html?|zip|exe|js|mjs|css|png|jpe?g|webp|mp[34]|mov|wav|md)(?::\d+)?(?:[/?#]|$)/i.test(value)) return null;
  return browserURL('https://' + value);
}

function urlsIn(prompt) {
  return Array.from(String(prompt).matchAll(addressTokens), m => address(m[0])).filter(Boolean);
}

function forbiddenSource(prompt) {
  if ([...String(prompt).matchAll(unsafeScheme)].some(m => !/^https?:/i.test(m[0]))) return true;
  return [...String(prompt).matchAll(addressTokens)].some(([raw]) => {
    if (/^https?:/i.test(raw)) return !address(raw);
    return /[?#]/.test(raw) && !browserURL('https://' + raw);
  });
}

export function hasBrowserAddress(prompt) { return !forbiddenSource(prompt) && urlsIn(prompt).length > 0; }

export function browserInstruction(prompt, replacement = '[selected page]') {
  if (forbiddenSource(prompt)) return null;
  const text = String(prompt).replace(addressTokens, raw => address(raw) ? replacement : raw);
  if (privateText.test(text) || [...text.matchAll(unsafeScheme)].length) return null;
  return text;
}

export function browserURL(raw) {
  if (typeof raw !== 'string' || raw.length > 8192 || /[\s\\]/u.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
    if ([...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1)).keys()].some(key => secretQuery.test(key))) return null;
    return url.href;
  } catch { return null; }
}

export function browserStartURL(prompt, requestedURL) {
  if (forbiddenSource(prompt)) throw Error('Use an HTTP or HTTPS web address without embedded credentials.');
  const urls = urlsIn(prompt);
  if (urls.length) {
    const candidate = requestedURL && browserURL(requestedURL);
    if (!candidate || !urls.includes(candidate)) return urls[0];
    return candidate;
  }
  if (/https?:\/\//i.test(prompt)) throw Error('Use a web address without embedded credentials.');
  const query = String(prompt).trim().replace(/^(?:(?:search (?:the )?web for|search for|look up|search)\s+|(?:搜索|搜一下|查找)\s*)/i, '');
  if (!query || query.length > 1000 || !browserInstruction(query) || /(?:^|\s)(?:~\/|\/Users\/|\/home\/|[a-z]:\\)/i.test(query)) {
    throw Error('Include the website address or a public search query.');
  }
  return 'https://www.google.com/search?q=' + encodeURIComponent(query);
}

export function normalizeBrowserSpec(spec) {
  if (spec?.kind !== 'browser' || !browserURL(spec.url) ||
      (spec.title !== undefined && (typeof spec.title !== 'string' || !spec.title.trim() || spec.title.length > 100))) {
    throw Error('Enter an HTTP or HTTPS page address for the browser task.');
  }
  return { kind: 'browser', url: browserURL(spec.url), ...(spec.title ? { title: spec.title.trim() } : {}) };
}

export function validBrowserReceipt(value) {
  return Boolean(value && ['done', 'handoff'].includes(value.status) && typeof value.text === 'string'
    && (value.layout===undefined || (value.status==='done' && typeof value.layout?.readOnly==='boolean' &&
      Array.isArray(value.layout.fields) && value.layout.fields.length>0 && value.layout.fields.length<=10 &&
      value.layout.fields.every(s=>s?.op==='read' && ['link','button','tab','heading','paragraph','row','list','item','article','text','page','searchResult'].includes(s.role) &&
        (s.label===undefined||typeof s.label==='string'&&s.label.length<=240) && (s.ordinal===undefined||Number.isInteger(s.ordinal)&&s.ordinal>0&&s.ordinal<=100)) &&
      Array.isArray(value.layout.actions) && value.layout.actions.length<=3 && value.layout.actions.every(a=>a?.op==='click' &&
        ['link','button','tab'].includes(a.role) && typeof a.label==='string' && a.label.trim() && a.label.length<=80) &&
      Array.isArray(value.readings) && value.readings.length===value.layout.fields.length && value.readings.every(v=>typeof v==='string' && v.length>0 && v.length<=4000)))
    && value.text.trim() && value.text.length <= 4096 && browserURL(value.sourceURL)
    && (value.subject === undefined || (value.status === 'done' && typeof value.subject === 'string'
      && value.subject.trim() && value.subject.length <= 80 && browserInstruction(value.subject) === value.subject))
    && (value.retry === undefined || (value.status === 'handoff' && browserURL(value.retry?.url)
      && typeof value.retry.prompt === 'string' && value.retry.prompt.trim() && value.retry.prompt.length <= 4000))
    && typeof value.observedAt === 'string' && Number.isFinite(Date.parse(value.observedAt)));
}

export function browserValue(task) {
  if (task.receipt?.status === 'handoff') return 'Needs your attention';
  return task.receipt?.readings?.[0] || task.receipt?.text || new URL(task.url).hostname;
}

export function browserHistoryDirection(prompt) {
  if (typeof prompt !== 'string') return null;
  const command = prompt.trim().replace(/[.!?。！？]+$/u, '').trim()
    .replace(/^(?:please\s+|(?:请|帮我|麻烦)\s*)/iu, '')
    .replace(/^(?:in (?:the|this) browser[, ]+|(?:在)?浏览器(?:里|中)?\s*)/iu, '');
  if (/^(?:back|(?:go|navigate) back(?: one page)?|(?:return|go back) to (?:the )?previous page|(?:go to )?(?:the )?previous page|后退(?:一页)?|(?:返回|回到|退回)(?:上(?:一|个)页(?:面)?|上一个页面)|上一页)$/iu.test(command)) return 'back';
  if (/^(?:forward|(?:go|navigate) forward(?: one page)?|(?:go forward to (?:the )?next page)|前进(?:一页)?)$/iu.test(command)) return 'forward';
  return null;
}

export function browserOperation(prompt) {
  return Boolean(browserHistoryDirection(prompt)) || /(?:\b(?:read|search|browse|look up|find|click|select|fill|open|go back|go forward)\b|浏览|查看|阅读|打开|读取|搜索|查找|查询|点击|填写|选中|后退|前进|返回上一页)/i.test(prompt);
}
