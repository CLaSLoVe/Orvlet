import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openProfile } from '../profile.cjs';
import { createTask, validateTask } from '../core.mjs';
import { normalizeEndpoint } from '../model.mjs';
import { openMemory } from '../memory.mjs';
import { createRequestRunner } from '../requests.mjs';

function temporaryProfile(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'orvlet-archive-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return { folder, open: () => openProfile(folder, { validateTask, normalizeEndpoint }) };
}
const note = (title, text = title) => createTask({ kind: 'note', title, text }, 'Note: ' + text);

test('a legacy shelf can archive, restart and restore a running timer with its unelapsed time', t => {
  const { folder, open } = temporaryProfile(t);
  let time = 1700000000000;
  t.mock.method(Date, 'now', () => time);
  const timer = createTask({ kind: 'timer', title: 'Tea', durationMs: 120000 }, 'Tea timer');
  const other = note('Glaze');
  fs.writeFileSync(path.join(folder,'cards.json'), JSON.stringify([timer,other]));
  const profile = open();
  time += 30000;
  profile.archive(timer.id);
  profile.archive(timer.id);
  assert.deepEqual(profile.load(),[other]);
  const [row] = open().archived();
  assert.equal(row.task.remainingMs,90000);
  assert.equal(row.task.deadline,null);
  assert.equal(row.resumeTimer,true);
  assert.throws(() => profile.save([timer,other]));
  assert.deepEqual(open().archived(),[row]);
  time += 480000;
  const restored = open().restore(timer.id);
  assert.deepEqual(restored,{...timer,remainingMs:90000,deadline:time+90000});
  assert.deepEqual(open().load(),[restored,other]);
  assert.deepEqual(open().restore(timer.id),restored);
  assert.deepEqual(open().archived(),[]);
});

test('restore preserves source receipt, ID, edits and existing cards; explicit removal creates no archive', t => {
  const { open } = temporaryProfile(t);
  const profile = open();
  const url = 'https://example.org/library';
  const source = createTask({ kind:'browser',title:'Studio hours',url,
    receipt:{status:'done',sourceURL:url,text:'10:30',observedAt:new Date().toISOString()} },'Read the library hours.');
  profile.save([source]);
  profile.archive(source.id);
  const sameName = note('Studio hours','Call the front desk.');
  profile.save([sameName]);
  const restored = open().restore(source.id);
  assert.deepEqual(restored,{...source,title:'2. Studio hours'});
  profile.save([restored]);
  assert.deepEqual(open().archived(),[]);
  assert.throws(() => profile.restore(sameName.id),/no longer exists/);
});

function setupRunner(t, profile, folder) {
  const memory = openMemory(folder);
  t.after(() => memory.close());
  const run = createRequestRunner({ profile,memory,commit() { throw Error('Recovery must reuse the original card.'); } });
  return { memory, run: (prompt, signal = new AbortController().signal) => run({ prompt,requestId:randomUUID() },signal) };
}

test('English and Chinese offline recovery keep the task conversation, with no rerun or model call', async t => {
  const { folder, open } = temporaryProfile(t);
  const profile = open();
  const { memory,run } = setupRunner(t,profile,folder);
  const original = note('Tea');
  const other = note('Desk');
  profile.save([original,other]);
  memory.seed(profile.load());
  memory.append(original.id,{role:'user',text:'Use a ceramic cup.'});
  profile.forDecisions = async () => { throw Error('Offline'); };
  const transport = t.mock.method(globalThis,'fetch',() => { throw Error('Unexpected network call'); });
  for (const prompt of ['Restore the archived task Tea', '请把之前归档的那个任务找回来', 'Restore Tea', 'Bring Tea back from the archive']) {
    profile.archive(original.id);
    assert.equal((await run(prompt)).taskId, original.id, prompt);
    assert.deepEqual(profile.load(), [original,other]);
    assert.equal(memory.history(original.id).at(-1).text,'Use a ceramic cup.');
  }
  assert.equal(transport.mock.callCount(),0);
});

test('ambiguous archive requests preserve both tasks and remain local', async t => {
  const { folder, open } = temporaryProfile(t);
  const profile = open();
  const { run } = setupRunner(t,profile,folder);
  for (const text of ['Green tea','Black tea']) {
    const task = note('Tea',text);
    profile.save([task]);
    profile.archive(task.id);
  }
  const transport = t.mock.method(globalThis,'fetch',() => { throw Error('Unexpected network call'); });
  for (const prompt of ['恢复归档的 Tea','Bring back my archived task']) {
    assert.ok((await run(prompt)).message);
    assert.deepEqual(profile.load(),[]);
  }
  assert.equal(profile.archived().length,2);
  assert.equal(transport.mock.callCount(),0);
});

test('Decisions gets only safe archive metadata, restores just the selected snapshot, and sees no archive on unrelated tasks', async t => {
  const { folder,open } = temporaryProfile(t);
  const profile = open();
  const tea = note('Tea ritual','Unsent tasting notes');
  const lamp = note('Desk lamp','Unsent lighting notes');
  profile.save([tea,lamp]);
  const { memory,run } = setupRunner(t,profile,folder);
  memory.seed(profile.load());
  profile.archive(tea.id);
  profile.archive(lamp.id);
  profile.forDecisions = async () => 'fixture-archive';
  const transport = t.mock.method(globalThis,'fetch',async (url,init) => {
    assert.equal(url,'https://api.openai.com/v1/decisions');
    const body = JSON.parse(init.body);
    const { request,candidates } = body.input[0].content[0].data;
    if (request.includes('independent')) {
      assert.deepEqual(candidates,[]);
      return new Response(null,{status:503});
    }
    assert.equal(candidates.length,2);
    assert.ok(candidates.every(c => c.availability === 'archived'));
    assert.ok(!init.body.includes('Unsent') && !init.body.includes(tea.id));
    const target = candidates.find(c => c.title === tea.title);
    const answers = body.questions.map(q => {
      const choice = {route:target.ref,family:'local',action:'none'}[q.name];
      return { type:'choice',name:q.name,choice,confidence:1,probabilities:q.choices.map(c =>
        ({value:c.value,probability:Number(c.value === choice)})) };
    });
    return Response.json({answers});
  });
  await assert.rejects(run('An independent new project.'),/Settings/);
  assert.deepEqual(profile.load(),[]);
  assert.equal((await run('Could you bring back the archived task about steeping leaves?')).taskId,tea.id);
  assert.deepEqual(profile.load(),[tea]);
  assert.deepEqual(profile.archived().map(r => r.task),[lamp]);
  assert.equal(transport.mock.callCount(),2);
});
