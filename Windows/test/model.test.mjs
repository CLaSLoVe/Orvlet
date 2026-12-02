import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeEndpoint, planRequest } from '../model.mjs';

const model = 'fixture-model';
const prompt = 'Count down to my next break in ten minutes';
const card = { kind: 'timer', title: 'Break', durationMs: 600000 };

test('connection URLs select the intended protocol and destination', () => {
  assert.equal(normalizeEndpoint('https://api.openai.com'), 'https://api.openai.com/v1/responses');
  assert.equal(normalizeEndpoint('http://localhost:11434/v1/'), 'http://localhost:11434/v1/chat/completions');
  assert.equal(normalizeEndpoint('https://example.org/service/responses'), 'https://example.org/service/responses');
  for (const url of ['http://example.org', 'file:///tmp/settings', 'https://sample@example.org', 'https://example.org/v1?key=x']) {
    assert.throws(() => normalizeEndpoint(url));
  }
});

test('official Responses and compatible Chat Completions create the same card', async t => {
  const key = 'fixture-model-key';
  const endpoints = ['https://api.openai.com/v1', 'http://localhost:1234/v1'];
  for (const [i, endpoint] of endpoints.entries()) {
    const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(url, normalizeEndpoint(endpoint));
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer ' + key);
      const body = JSON.parse(options.body);
      assert.equal(body.model, model);
      assert.ok(!options.body.includes(key));
      const content = JSON.stringify(card);
      if (i === 0) {
        assert.equal(body.input, prompt);
        assert.equal(body.store, false);
        return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: content }] }] });
      }
      assert.deepEqual(body.messages.at(-1), { role: 'user', content: prompt });
      return Response.json({ choices: [{ message: { content } }] });
    });
    assert.deepEqual(await planRequest(prompt, { endpoint, model, key }), card);
    assert.equal(fetchMock.mock.calls.length, 1);
    fetchMock.mock.restore();
  }
});

test('model instructions, invented sources and claims cannot create executable cards', async t => {
  const config = { endpoint: 'https://example.org/v1', model };
  const results = [
    { kind: 'unsupported' },
    { kind: 'timer', durationMs: -5000 },
    { kind: 'link', url: 'https://unspecified.example' },
    { kind: 'music', url: 'orvlet-media:' + crypto.randomUUID() },
    { kind: 'note', text: 'I booked the hotel.' },
    { kind: 'script', code: 'throw 0' },
  ];
  for (const obj of results) {
    const stub = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ choices: [{ message: { content: JSON.stringify(obj) } }] }));
    await assert.rejects(planRequest('Find live hotel prices', config));
    stub.mock.restore();
  }
});

test('missing setup and failed providers do not leak request or response content', async t => {
  await assert.rejects(planRequest(prompt, { endpoint: '', model: '' }), /Settings/);
  const message = 'sensitive provider text';
  t.mock.method(globalThis, 'fetch', async () => new Response(message, { status: 401 }));
  await assert.rejects(planRequest(prompt, { endpoint: 'https://example.org', model }), error =>
    /HTTP 401/.test(error.message) && !error.message.includes(message));
});

test('a configured model returns a newly designed calculator, never executable code', async t => {
  const spec = {
    kind: 'calculator', title: 'Fabric area',
    inputs: [{ id: 'width', label: 'Width', value: 3, unit: 'm' },
      { id: 'length', label: 'Length', value: 4, unit: 'm' }],
    results: [{ label: 'Area', unit: 'm²', tokens: ['width', 'length', '*'] }],
    html: 'untrusted extra field',
  };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(spec) } }] }));
  const card = await planRequest('Build a fabric area calculator for 3 by 4 metres', { endpoint: 'https://example.org/v1', model });
  assert.equal(card.kind, 'calculator');
  assert.equal(card.title, 'Fabric area');
  assert.deepEqual(card.results, spec.results);
  assert.ok(!('html' in card));
});

test('a saved API key embedded in the request is kept out of model calls', async t => {
  const transport = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network call'); });
  await assert.rejects(planRequest('My token is fixture-example', {
    endpoint: 'https://example.com/v1', model, key: 'fixture-example',
  }), /Remove your API key/);
  assert.equal(transport.mock.calls.length, 0);
});

test('moving an existing event retains its duration and private fields without including them in the model request', async t => {
  const previousCalendar = { title: 'Review', start: '2027-03-12T08:00:00', end: '2027-03-12T09:30:00',
    allDay: false, calendar: 'Orvlet', timeZone: 'Asia/Hong_Kong', location: 'Studio', notes: 'Local-only directions' };
  const config = { endpoint: 'https://example.org', model };
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.ok(!init.body.includes('Local-only directions'));
    return Response.json({ choices: [{ message: { content: JSON.stringify({ kind: 'calendar', event: { start: '2027-03-15T11:30' } }) } }] });
  });
  const card = await planRequest('Move the start to Monday at 11:30', config, { previousCalendar, current: { kind: 'calendar' } });
  assert.equal(card.event.end, '2027-03-15T13:00:00');
  for (const key of ['calendar','location','notes','title']) assert.equal(card.event[key], previousCalendar[key]);
});

test('a browser follow-up keeps the selected address local when the model suggests a different source', async t => {
  const sourceURL = 'https://example.org/selected-record';
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.ok(!init.body.includes('selected-record'));
    return Response.json({ choices: [{ message: { content: '{"kind":"browser","url":"https://example.net"}' } }] });
  });
  const card = await planRequest('When is it due?', { endpoint: 'https://example.org', model }, { current: { kind: 'browser' }, sourceURL });
  assert.equal(card.url, sourceURL);
});

test('an exact Messages endpoint receives the saved custom options and credential header',async t=>{
  const endpoint='https://service.example.org/model?version=1';
  const key='fixture-credential';
  const config={endpoint,model,key,protocol:'messages',
    headers:{'X-Trace':'example'}, options:{exactURL:true,authentication:'custom',
      authHeader:'X-Client-Key',authPrefix:'Token ',maxTokens:255,temperature:0,parameters:{top_p:0.8}}};
  const fetchMock=t.mock.method(globalThis,'fetch',async (url,init)=>{
    assert.equal(url,endpoint);
    assert.equal(init.headers['X-Client-Key'],'Token '+key);
    assert.equal(init.headers.Authorization,undefined);
    assert.equal(init.headers['X-Trace'],'example');
    const body=JSON.parse(init.body);
    assert.equal(body.max_tokens,255);
    assert.equal(body.top_p,0.8);
    assert.equal(body.temperature,0);
    assert.equal(body.messages.at(-1).content,prompt);
    return Response.json({content:[{type:'text',text:JSON.stringify(card)}]});
  });
  assert.deepEqual(await planRequest(prompt,config),card);
  await assert.rejects(planRequest(prompt,{...config,options:{...config.options,parameters:{store:true}}}),/host manages/);
  assert.equal(fetchMock.mock.calls.length,1);
});
