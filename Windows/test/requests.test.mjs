import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createTask } from '../core.mjs';
import { openMemory } from '../memory.mjs';
import { createRequestRunner } from '../requests.mjs';

const routingURL = 'https://api.openai.com/v1/decisions';
const modelURL = 'https://example.org/v1/chat/completions';

function responseToQuestions(wire, selections) {
  const answers = wire.questions.map(q => {
    const choice = selections[q.name];
    return { type: 'choice', name: q.name, choice, confidence: 1,
      probabilities: q.choices.map(({ value }) => ({ value, probability: Number(choice === value) })) };
  });
  return Response.json({ answers });
}

function setup(t, { decide, plan, cards }) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'orvlet-requests-'));
  const memory = openMemory(folder);
  t.after(() => { memory.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  memory.seed(cards);
  const profile = {
    load: () => structuredClone(cards),
    forDecisions: async () => 'routing-fixture',
    forRequest: async () => ({ endpoint: modelURL, model: 'fixture', key: 'model-fixture' }),
  };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const wire = JSON.parse(init.body);
    const fast = url === routingURL;
    calls.push({
      url, authorization: init.headers.Authorization, redirect: init.redirect,
      payload: fast ? wire.input[0].content[0].data : JSON.parse(wire.messages[1].content),
    });
    if (fast) return decide ? decide(wire) : new Response(null, { status: 503 });
    if (url !== modelURL || !plan) throw new Error('Unexpected model request');
    const content = JSON.stringify(plan(calls.at(-1).payload));
    return Response.json({ choices: [{ message: { content } }] });
  });
  const runner = createRequestRunner({ profile, memory, commit(task, owner) {
    if (owner) cards.splice(cards.findIndex(c => c.id === owner), 1, task);
    else cards.push(task);
    memory.seed(cards);
  } });
  return { memory, calls, run: (prompt, taskId) => runner({ prompt, taskId, requestId: randomUUID() }, new AbortController().signal) };
}

const timer = title => createTask({ kind: 'timer', title, durationMs: 120000 }, 'Count down for ' + title);
const note = (title, text) => createTask({ kind: 'note', title, text }, 'Keep ' + text);

test('a high confidence control updates only its routed timer; a local resume works without either model', async t => {
  const cards = [timer('Tea'), timer('Pasta')];
  const other = structuredClone(cards[1]);
  const { calls, run, memory } = setup(t, { cards, decide: wire => responseToQuestions(wire, {
    route: 'task_0', family: 'local', action: 'pause',
  }) });
  assert.equal((await run('Could you hold the tea countdown?')).taskId, cards[0].id);
  assert.equal(cards[0].deadline, null);
  assert.deepEqual(cards[1], other);
  assert.equal((await run('Resume Tea')).taskId, cards[0].id);
  assert.ok(cards[0].deadline > Date.now());
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, routingURL);
  assert.equal(calls[0].authorization, 'Bearer routing-fixture');
  assert.equal(memory.history(other.id).length, 1);
});

test('a routed question reads only its own history; a new same-kind request creates an independent card', async t => {
  const cards = [timer('Tea'), timer('Pasta')];
  let route = 'task_0';
  const { calls, run, memory } = setup(t, { cards,
    decide: wire => responseToQuestions(wire, { route, family: 'local', action: 'none' }),
    plan: payload => payload.current ? { kind: 'reply', text: 'Use a ceramic cup.' }
      : { kind: 'timer', title: 'Oolong', durationMs: 90000 },
  });
  memory.append(cards[0].id, { role: 'user', text: 'Use a ceramic cup.' });
  memory.append(cards[1].id, { role: 'user', text: 'Use the blue colander.' });
  const before = structuredClone(cards);
  const followup = await run('What did I choose to use?');
  assert.equal(followup.taskId, cards[0].id);
  assert.equal(followup.message, 'Use a ceramic cup.');
  assert.match(JSON.stringify(calls[1].payload.memory), /ceramic cup/);
  assert.doesNotMatch(JSON.stringify(calls), /blue colander/);
  assert.doesNotMatch(JSON.stringify(calls[0].payload), /ceramic cup|Count down for/);
  assert.deepEqual(cards, before);
  route = 'new';
  const separate = await run('Time a separate oolong infusion.');
  assert.equal(separate.taskId, cards[2].id);
  assert.equal(cards[2].title, 'Oolong');
  assert.deepEqual(cards.slice(0, 2), before);
  assert.deepEqual(calls.map(c => c.url), [routingURL, modelURL, routingURL, modelURL]);
  assert.deepEqual(calls.map(c => c.authorization), ['Bearer routing-fixture','Bearer model-fixture','Bearer routing-fixture','Bearer model-fixture']);
  assert.ok(calls.every(c => c.redirect === 'error'));
  assert.equal(calls[3].payload.family, 'local');
  for (const field of ['current', 'memory', 'candidates']) assert.ok(!Object.hasOwn(calls[3].payload, field));
  assert.equal(memory.history(cards[2].id)[0].text, 'Time a separate oolong infusion.');
});

test('unavailable Decisions falls back to a candidate-only request, then a scoped answer or clarification', async t => {
  const cards = [note('Glaze', 'Use a satin finish'), note('Frame', 'Use a steel frame')];
  const { calls, run, memory } = setup(t, { cards, plan: payload => {
    if (payload.request === 'Help me decide which one.') return { kind: 'clarify', text: 'Which project should I use?' };
    return payload.current ? { kind: 'reply', text: 'Yes, use the satin finish.' } : { kind: 'continue', candidate: 'task_0' };
  } });
  const initial = structuredClone(cards);
  assert.equal((await run('What finish did I choose?')).taskId, cards[0].id);
  assert.deepEqual(calls.map(c => c.url), [routingURL, modelURL, modelURL]);
  assert.deepEqual(calls[1].payload.candidates.map(c => c.ref), ['task_0', 'task_1']);
  assert.ok(!calls[1].payload.memory && !calls[1].payload.current);
  assert.match(JSON.stringify(calls[2].payload.memory), /satin finish/);
  assert.doesNotMatch(JSON.stringify(calls), /steel frame/);
  assert.equal(memory.history(cards[0].id).at(-1).text, 'Yes, use the satin finish.');
  await assert.rejects(run('Help me decide which one.'), /Which project should I use\?/);
  assert.deepEqual(cards, initial);
  const count = calls.length;
  await assert.rejects(run('Which finish?', randomUUID()), /no longer on the list/);
  assert.equal(calls.length, count);
});

test('a forgotten card title cannot leak from routing candidates after the original conversation was cleared', async t => {
  const cards = [note('Satin finish', 'Satin finish')];
  const { run, calls, memory } = setup(t, { cards, plan: () => ({ kind: 'clarify', text: 'Which project?' }) });
  memory.clearTask(cards[0].id);
  await assert.rejects(run('Which project did I mean?'), /Which project/);
  assert.equal(calls.length, 2);
  for (const call of calls) assert.doesNotMatch(JSON.stringify(call.payload), /satin finish/i);
});
