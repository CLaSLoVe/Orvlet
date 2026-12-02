import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { NativePage } from '../native-page.cjs';
import { browserURL, browserStartURL, browserHistoryDirection, browserInstruction, hasBrowserAddress, normalizeBrowserSpec, validBrowserReceipt, browserValue } from '../browser-card.mjs';

test('standalone browser history commands distinguish travel from site pagination and unrelated requests', () => {
  for (const prompt of ['Go back one page.', 'Please return to the previous page', '请返回上一页。','浏览器后退']) {
    assert.equal(browserHistoryDirection(prompt), 'back', prompt);
  }
  for (const prompt of ['Go forward', 'Navigate forward one page!', '请浏览器前进一页']) {
    assert.equal(browserHistoryDirection(prompt), 'forward', prompt);
  }
  for (const prompt of ['Click Next page', '下一页', 'Do not go back', 'Go back and read the title', 'Forward the email']) {
    assert.equal(browserHistoryDirection(prompt), null, prompt);
  }
});

test('browser navigation preserves the requested source and declines credentials and non-web schemes', () => {
  const prompt = 'Read https://example.org/events for me';
  assert.equal(browserStartURL(prompt, 'https://other.example'), 'https://example.org/events');
  assert.equal(new URL(browserStartURL('Search for tea shops')).searchParams.get('q'), 'tea shops');
  for (const url of ['https://person@example.org', 'file:///notes', 'https://example.org/?access_token=private']) {
    assert.equal(browserURL(url), null);
    assert.throws(() => normalizeBrowserSpec({ kind: 'browser', url }));
  }
});

test('plain domain names are source addresses while email, file paths and unsafe links never become searches', () => {
  for (const [prompt, expected] of [['Open example.org and read the main heading', 'https://example.org/'],
    ['在 example.org 查看标题', 'https://example.org/'], ['example.org/a', 'https://example.org/a'],
    ['Read news.example.co.uk:8443/list?p=2', 'https://news.example.co.uk:8443/list?p=2']]) {
    assert.equal(hasBrowserAddress(prompt), true);
    assert.equal(browserStartURL(prompt), expected);
    assert.ok(!browserInstruction(prompt).includes(new URL(expected).hostname));
  }
  const home = ['', 'home', 'fixture'].join('/');
  const email = ['test.user+alias', 'sub.example.org'].join('@');
  const authenticated = new URL('https://example.org');
  authenticated.username = 'fixture';
  authenticated.password = 'example';
  for (const text of ['email test@example.org', 'email ' + email, 'report.pdf', home + '/example.org']) {
    assert.equal(hasBrowserAddress(text), false, text);
  }
  for (const input of ['Search for ' + email, 'Search my private diagnosis',
    'Open file://' + home + '/report.pdf', 'Open javascript:alert(1)', 'Search for ' + authenticated.href,
    'Read example.org/?sid=fixture', 'Read https://example.org and ' + authenticated.href]) {
    assert.throws(() => browserStartURL(input), undefined, input);
  }
});

test('only a host receipt with an actual source and observation time can be displayed', () => {
  const task = normalizeBrowserSpec({ kind: 'browser', url: 'https://example.org',
    receipt: { status: 'done', text: 'unverified' }, title: 'Conference' });
  assert.equal(task.receipt, undefined);
  const receipt = { status: 'done', text: 'Registration opens at 10:00', sourceURL: task.url,
    observedAt: new Date().toISOString() };
  assert.equal(validBrowserReceipt(receipt), true);
  assert.equal(validBrowserReceipt({ ...receipt, sourceURL: 'file:///secret' }), false);
  assert.equal(validBrowserReceipt({ ...receipt, subject: 'Registration' }), true);
  assert.equal(validBrowserReceipt({ ...receipt, subject: 'https://example.org/private' }), false);
  assert.equal(browserValue({ ...task, receipt }), receipt.text);
});
test('extension settings survive their initial empty document and stay in the installed origin', async () => {
  const host = 'a'.repeat(32);
  const url = 'chrome-extension://' + host + '/options.html';
  const pipe = new EventEmitter();
  const closed = [];
  pipe.send = async (method, params) => {
    if (method === 'Page.getFrameTree') return {frameTree:{frame:{id:'main',url:'about:blank'}}};
    if (method === 'Target.closeTarget') closed.push(params.targetId);
    return {};
  };
  const page = new NativePage(pipe,'session','options',url,host);
  await page.init();
  const navigate = url => pipe.emit('notification',{sessionId:'session',method:'Page.frameNavigated',params:{frame:{id:'main',url}}});
  navigate(url);
  assert.equal(page.getURL(),url);
  assert.deepEqual(closed,[]);
  navigate('about:blank');
  assert.deepEqual(closed,['options']);
});
