import test from 'node:test';
import assert from 'node:assert/strict';
import { decideRoute } from '../decisions.mjs';
import { safeForMemory } from '../memory.mjs';

const key = 'decisions-wire-fixture';
const tasks = [
  { id: 'internal-card-1', kind: 'timer', title: 'Tea', durationMs: 100000, prompt: 'Full prior request' },
  { id: 'internal-card-2', kind: 'note', title: 'Private appointment', text: 'Old conversation' },
  { id: 'internal-card-3', kind: 'timer', title: key },
];
const input = { prompt: 'Hold my tea countdown', tasks, key, safeText: safeForMemory };

function answer(question, choice, confidence) {
  return {
    name: question.name, type: 'choice', choice, confidence,
    probabilities: question.choices.map(({ value }) => ({
      value, probability: value === choice ? confidence : (1 - confidence) / (question.choices.length - 1),
    })),
  };
}

function choices(body, routeConfidence = 0.96, familyConfidence = 0.80) {
  const [route, family, action] = body.questions;
  return [answer(route, 'task_0', routeConfidence), answer(family, 'local', familyConfidence), answer(action, 'pause', routeConfidence)];
}

test('Decisions sends the Mac wire format to the official endpoint and returns the local owner', async t => {
  let request;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    request = new Request(url, init);
    const body = await request.clone().json();
    return Response.json({ answers: choices(body) });
  });
  const result = await decideRoute(input);
  assert.deepEqual(result, { route: 'task_0', targetId: tasks[0].id, action: 'pause', family: 'local' });
  assert.equal(request.url, 'https://api.openai.com/v1/decisions');
  assert.equal(request.method, 'POST');
  assert.equal(request.redirect, 'error');
  assert.equal(request.headers.get('authorization'), 'Bearer ' + key);
  const wire = await request.json();
  assert.equal(wire.model, 'gpt-6-luna');
  assert.deepEqual(wire.input, [{ role: 'user', content: [{ type: 'input_json', data: {
    request: input.prompt, candidates: [
      { ref: 'task_0', kind: 'timer', title: 'Tea' }, { ref: 'task_1', kind: 'note' }, { ref: 'task_2', kind: 'timer' },
    ],
  } }] }]);
  assert.deepEqual(wire.questions.map(q => [q.name, q.type]), [['route','choice'], ['family','choice'], ['action','choice']]);
  assert.deepEqual(wire.questions[0].choices.map(c => c.value), ['new','unsure','task_0','task_1','task_2']);
});

test('ownership, controls and families must independently meet their confidence thresholds', async t => {
  let scores = [0.90, 0.70];
  t.mock.method(globalThis, 'fetch', async (_url, init) => Response.json({ answers: choices(JSON.parse(init.body), ...scores) }));
  assert.equal((await decideRoute(input)).targetId, tasks[0].id);
  scores = [0.899, 0.70];
  assert.deepEqual(await decideRoute(input), { route: null, targetId: null, family: 'local', action: null });
  scores = [0.90, 0.699];
  assert.deepEqual(await decideRoute(input), { route: 'task_0', targetId: tasks[0].id, family: null, action: 'pause' });
});

test('malformed distributions cannot select a card; outages allow fallback, cancellation propagates', async t => {
  let respond;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    init.signal.throwIfAborted();
    return respond(choices(JSON.parse(init.body)));
  });
  for (const damage of [
    a => { a.probabilities.pop(); },
    a => { a.probabilities[0] = a.probabilities[1]; },
    a => { a.probabilities[0].probability = 0.85; },
    a => { a.confidence = null; },
    a => { a.choice = 'task_99'; },
  ]) {
    respond = answers => { damage(answers[0]); return Response.json({ answers }); };
    assert.equal((await decideRoute(input)).targetId, null);
  }
  respond = answers => Response.json({ answers: [...answers, answers[0]] });
  assert.equal(await decideRoute(input), null);
  respond = () => new Response(null, { status: 503 });
  assert.equal(await decideRoute(input), null);
  respond = () => { throw new TypeError('Fixture network unavailable'); };
  assert.equal(await decideRoute(input), null);
  await assert.rejects(decideRoute({ ...input, signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('sensitive, long and unconfigured requests never enter Decisions; candidate lists are bounded', async t => {
  let payload;
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    payload = JSON.parse(init.body).input[0].content[0].data;
    return new Response(null, { status: 503 });
  });
  for (const extra of [{ prompt: 'Use my password' }, { prompt: 'x '.repeat(401) }, { prompt: key }, { key: '' }]) {
    assert.equal(await decideRoute({ ...input, ...extra }), null);
  }
  assert.equal(fetch.mock.callCount(), 0);
  await decideRoute({ ...input, tasks: Array.from({ length: 14 }, (_, i) => ({ id: 'id-' + i, title: 'Tea', kind: 'timer' })) });
  assert.equal(payload.candidates.length, 12);
});
