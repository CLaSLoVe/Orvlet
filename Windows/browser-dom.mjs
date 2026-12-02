// Runs in Chromium's isolated world. The model never supplies JavaScript or a selector.
export function pageAction(step) {
  if(step.expectedURL && location.href!==step.expectedURL)return {state:'stale'};
  const clean = value => String(value || '').replace(/\s+/gu, ' ').trim();
  const norm = value => clean(value).normalize('NFKC').toLocaleLowerCase();
  const visible = el => el && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    && !el.closest('[hidden],[inert],[aria-hidden="true"]') && el.getBoundingClientRect().height > 0;
  const inPage = sel => Array.from(document.querySelectorAll(sel)).filter(visible);
  const sensitive = /(?:passw(?:or)?d|\bpin\b|otp|one[ -]time|verification code|credit card|cvv|cvc|security code|tax id|密码|验证码|银行卡|身份证|密钥)/i;
  const fields = inPage('input,textarea,select');
  const idPage = /(?:^|\/)(?:sign[-_]?in|log[-_]?in|logon|authorize|oauth2?)(?:\/|$)/i.test(location.pathname);
  if (idPage) {
    const rejection = /(?:this browser or app may not be secure|(?:your |this )?browser (?:is )?(?:not supported|unsupported)|此浏览器或应用可能不安全|不支持(?:此|当前)浏览器)/i;
    if (rejection.test(document.body?.innerText?.slice(0, 2000) || '')) return { state: 'unsupported' };
  }
  const protectedForm = fields.some(el => el.type === 'password' || el.autocomplete === 'one-time-code');
  if (protectedForm || (idPage && fields.some(el => el.type === 'email' || el.autocomplete === 'username'))) {
    return { state: 'login' };
  }
  if (step.op === 'observe') return { state: 'ready' };
  const selectors = {
    link: 'a[href],[role="link"]',
    searchResult: 'main a[href]:has(h3),#search a[href]:has(h3),#b_results .b_algo h2 a[href],a[data-testid="result-title-a"],a.result__a',
    button: 'button,[role="button"],input[type="button"],input[type="submit"],summary',
    tab: '[role="tab"]',
    field: 'input:not([type]),input[type="text"],input[type="search"],input[type="number"],input[type="date"],textarea',
    select: 'select',
    heading: 'h1,h2,h3,h4,h5,h6,[role="heading"]',
    paragraph: 'p,dd,figcaption,output,[role="status"]',
    row: 'tr,[role="row"]',
    list: 'ul,ol,[role="list"]',
    item: 'li,[role="listitem"]',
    article: 'article,[role="article"],main,[role="main"]',
    text: 'h1,h2,h3,h4,p,dt,dd,output,figcaption,tr,li,[role="status"],td,th,span,div',
  };
  const labelFor = el => {
    const refs = (el.getAttribute('aria-labelledby') || '').split(/\s+/)
      .map(id => document.getElementById(id)?.innerText).filter(Boolean).join(' ');
    const labels = Array.from(el.labels || []).map(label => label.innerText).join(' ');
    return clean(el.getAttribute('aria-label') || refs || labels || el.getAttribute('placeholder') ||
      (['button', 'submit'].includes(el.type) ? el.getAttribute('value') : '') ||
      el.innerText || el.getAttribute('title') || el.getAttribute('alt') || el.querySelector('img[alt]')?.alt);
  };
  if (step.op === 'layout') {
    // Only emit a fixed vocabulary or a name the human already typed. No reading,
    // field value, URL or new site-supplied label is passed to the planner.
    const standard = ['Search', 'Find', 'Next', 'Previous', 'Show more', 'Load more', 'Filter', 'Sort', 'More',
      '搜索', '查询', '下一页', '上一页', '更多', '筛选', '排序'];
    const request = norm(step.request);
    const counts = {}, controls = [];
    for (const role of ['field', 'select', 'button', 'link', 'tab', 'searchResult', 'heading', 'row', 'paragraph', 'item']) {
      const items = inPage(selectors[role]);
      if (items.length) counts[role] = Math.min(100, items.length);
      if (!['field', 'select', 'button', 'link', 'tab'].includes(role)) continue;
      for (const item of items.slice(0, 100)) {
        const name = labelFor(item);
        if (!name || name.length > 60 || sensitive.test(name)) continue;
        const fixed = standard.find(s => norm(s) === norm(name));
        if (fixed || request.includes(norm(name))) {
          const label = fixed || name;
          if (controls.length < 30 && !controls.some(c => c.role === role && c.label === label)) controls.push({ role, label });
        }
      }
    }
    return { state: 'ok', counts, controls };
  }
  const secretText = /(?:-----BEGIN |\bBearer\s+[\w.-]+|\bsk-[A-Za-z0-9_-]{12,}|(?:api[ _-]?key|password|密码|密钥)\s*[:=：]\s*\S+)/i;
  function reading(el) {
    if (el.closest('form,[contenteditable="true"]') || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return '';
    if (el.querySelector('input[type="password"],[autocomplete="one-time-code"]')) return '';
    const text = clean(el.innerText);
    return secretText.test(text) ? '' : text.slice(0, 4000);
  }
  if (step.op === 'scroll') {
    const old = window.scrollY;
    window.scrollBy({ top: (step.direction === 'up' ? -1 : 1) * innerHeight * .85, behavior: 'instant' });
    return { state: 'ok', change: old !== scrollY };
  }
  const read = step.op === 'read';
  if (read && step.role === 'page' && !step.label) {
    const root = inPage('main,article,[role="main"]')[0] || document.body;
    const snippets = Array.from(root.querySelectorAll('h1,h2,h3,p,dt,dd,li,tr,figcaption,[role="status"]'))
      .filter(el => visible(el) && !el.closest('nav,header,footer,aside,form')).map(reading).filter(Boolean);
    const text = (snippets.length ? [...new Set(snippets)].join('\n') : reading(root)).slice(0, 4000);
    return text ? { state: 'ok', text } : { state: 'missing' };
  }

  const role = step.role || (read ? 'text' : step.op === 'fill' ? 'field' : step.op === 'select' ? 'select' : 'button');
  let elements = inPage(selectors[role] || selectors.text);
  if (role === 'text') {
    // Prefer the leaf containing the reading over a surrounding page-sized container.
    elements = elements.filter(el => !el.matches('span,div') || !el.children.length);
  }
  const needle = norm(step.label);
  if (needle) {
    const title = el => norm(read ? reading(el) : labelFor(el));
    const exact = elements.filter(el => title(el) === needle);
    elements = exact.length || step.exact ? exact : elements.filter(el => title(el).includes(needle));
  }
  if (!elements.length) return { state: 'missing' };
  if (elements.length > 1 && !step.ordinal) return { state: 'ambiguous' };
  const el = elements[(step.ordinal || 1) - 1];
  if (!el) return { state: 'missing' };

  if (read) {
    let value = el;
    if (step.near) {
      if (el.matches('dt,th') && el.nextElementSibling?.matches('dd,td')) value = el.nextElementSibling;
      else if (el.nextElementSibling && visible(el.nextElementSibling)) value = el.nextElementSibling;
      else return { state: 'missing' };
    }
    const text = reading(value);
    return text ? { state: 'ok', text } : { state: 'missing' };
  }

  if(step.op!=='probe')el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  const rect = el.getBoundingClientRect();
  const top = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, rect.left + rect.width / 2)),
    Math.min(innerHeight - 1, Math.max(0, rect.top + rect.height / 2)));
  if (!top || (!el.contains(top) && !top.contains(el)) || el.matches(':disabled,[readonly],[aria-disabled="true"]')) {
    return { state: 'blocked' };
  }
  const label = labelFor(el);
  const fieldInfo = [label, el.name, el.id, el.autocomplete, el.type].join(' ');
  if (sensitive.test(fieldInfo) || el.closest('form')?.querySelector('input[type="password"]')) return { state: 'restricted' };

  if (step.op === 'fill') {
    if (!el.matches(selectors.field) || (el.autocomplete && /^(?:cc-|new-password|current-password|one-time-code)/.test(el.autocomplete))) {
      return { state: 'restricted' };
    }
    const prototype = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(el, step.value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { state: el.value === step.value ? 'ok' : 'blocked' };
  }
  if (step.op === 'select') {
    if (el.tagName !== 'SELECT') return { state: 'restricted' };
    const options = [...el.options].filter(o => !o.disabled && norm(o.label) === norm(step.value));
    if (options.length !== 1) return { state: options.length ? 'ambiguous' : 'missing' };
    el.value = options[0].value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { state: el.selectedOptions[0] === options[0] ? 'ok' : 'blocked' };
  }

  // Automatically operate navigation, disclosure, search and filter controls. Other
  // write-capable controls stay in the owned window for the user to operate.
  const navigation = /^(?:search|find|look up|apply filters?|filter|sort|next|previous|back|more|load more|show(?: more| details)?|details|expand|collapse|view|搜索|查找|查询|筛选|排序|下一页|上一页|更多|查看|详情|展开|收起)(?:\b|\s|$)/i;
  const externalAction = /(?:\b(?:delete|remove|send|publish|share|upload|purchase|buy|checkout|pay|book|reserve|subscribe|withdraw|transfer|logout|unsubscribe|confirm order)\b|删除|提交订单|下单|支付|购买|转账|发送|预订|预约|登出|退出登录|发布|上传)/i;
  if (externalAction.test(label)) return { state: 'restricted' };
  if (el.matches('a[href]')) {
    let target;
    try { target = new URL(el.href); } catch { return { state: 'restricted' }; }
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || el.hasAttribute('download') ||
        externalAction.test(target.pathname)) return { state: 'restricted' };
    // A target=_blank link is handed off into this same task-owned page.
    if(step.op==='probe')return {state:'ok'};
    if (el.target && el.target !== '_self') location.assign(target.href);
    else el.click();
    return { state: 'ok', destination: target.href };
  }
  if (!(el.matches('summary,[role="tab"],[aria-expanded]') || navigation.test(label))) return { state: 'restricted' };
  if(step.op==='probe')return {state:'ok'};
  el.click();
  return { state: 'ok' };
}
