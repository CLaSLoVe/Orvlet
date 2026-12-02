import assert from 'node:assert/strict';
import test from 'node:test';
import { createTask, parseRequest, remainingMs, taskValue, toggleTimer, validateTask } from '../core.mjs';

test('English and Chinese commands produce the same editable bill', () => {
  const english = 'Split HK$360 between four people.';
  const chinese = '360 港币，四个人平摊。';
  const spec = { kind: 'bill', amount: 360, people: 4, currency: 'HKD' };
  assert.deepEqual(parseRequest(english), spec);
  assert.deepEqual(parseRequest(chinese), spec);
  const bill = createTask(spec, chinese);
  assert.match(taskValue(bill), /90/);
  assert.match(taskValue({ ...bill, people: 2 }), /180/);
  assert.equal(parseRequest('split 12 between zero people'), null);
  assert.equal(parseRequest('split EUR 168 between twenty-one friends').people, 21);
  assert.equal(parseRequest('split 60 across 3').currency, '');
});

test('a named timer uses its deadline across relaunch and the remaining time across pauses', () => {
  const prompt = '25分钟后提醒我喝水';
  const start = 1000;
  const timer = createTask(parseRequest(prompt), prompt, [], start);
  assert.equal(timer.title, '喝水');
  assert.equal(taskValue(JSON.parse(JSON.stringify(timer)), start + 90000), '23:30');
  const paused = toggleTimer(timer, start + 90000);
  assert.equal(paused.deadline, null);
  assert.equal(taskValue(paused, start + 240000), '23:30');
  const resumed = toggleTimer(paused, start + 240000);
  assert.equal(taskValue(resumed, start + 270000), '23:00');
  assert.equal(remainingMs(resumed, resumed.deadline + 1000), 0);
  assert.equal(taskValue(toggleTimer(resumed, resumed.deadline), resumed.deadline), '25:00');
  assert.equal(validateTask({ ...paused, remainingMs: -1 }), false);
});

test('readable names distinguish three timers with identical values after serialization', () => {
  const prompt = 'Set a 25-minute focus timer';
  const specs = parseRequest(prompt);
  const tasks = [];
  for (let i = 0; i < 3; ++i) tasks.push(createTask(specs, prompt, tasks, 1000));
  assert.equal(tasks[0].title, 'focus');
  assert.equal(new Set(tasks.map(task => task.title.slice(0, 10))).size, 3);
  assert.equal(new Set(tasks.map(task => task.id)).size, 3);
  assert.ok(JSON.parse(JSON.stringify(tasks)).every(validateTask));
  assert.deepEqual(parseRequest('倒计时二十五分钟'), { kind: 'timer', durationMs: 1500000 });
  assert.deepEqual(parseRequest('Set a timer for 1 hour and 30 minutes.'), { kind: 'timer', durationMs: 5400000 });
  assert.equal(parseRequest('I ran for 25 minutes'), null);
  assert.equal(parseRequest('set a timer for 5 minutes and book a hotel'), null);
  assert.equal(parseRequest('set a timer for -5 minutes'), null);
});

test('clock, note, media and link requests retain their source', () => {
  const clock = parseRequest('What time is it in Tokyo?');
  assert.equal(clock.zone, 'Asia/Tokyo');
  assert.equal(parseRequest('纽约时间').zone, 'America/New_York');
  assert.equal(parseRequest('Nowhere/Invalid clock'), null);
  assert.equal(parseRequest('记住：给小林打电话').text, '给小林打电话');
  assert.equal(parseRequest('play quiet jazz').query, 'quiet jazz');
  assert.equal(parseRequest('播放 https://example.org/song.ogg').url, 'https://example.org/song.ogg');
  assert.deepEqual(parseRequest('打开 https://example.org/help'), { kind: 'link', url: 'https://example.org/help' });
  assert.equal(parseRequest('play file:///example.ogg'), null);
  assert.equal(parseRequest('run an arbitrary command'), null);
});

test('only typed fields and safe sources become cards', () => {
  assert.throws(() => createTask({ kind: 'link', url: 'javascript:example()' }, 'open a link'));
  assert.throws(() => createTask({ kind: 'link', url: 'https://someone@example.com/' }, 'open a link'));
  const id = crypto.randomUUID();
  assert.ok(validateTask(createTask({ kind: 'music', url: 'orvlet-media:' + id }, 'Local recording')));
  assert.throws(() => createTask({ kind: 'link', url: 'orvlet-media:' + id }, 'A link'));
  assert.throws(() => createTask({ kind: 'bill', amount: Infinity, people: 2, currency: '' }, 'Dinner'));
  const task = createTask({ kind: 'timer', id: 'fake', deadline: 0, durationMs: 60000, code: 'ignored' }, 'Tea', [], 0);
  assert.equal(task.deadline, 60000);
  assert.notEqual(task.id, 'fake');
  assert.ok(!('code' in task));
});

test('an unfamiliar generated calculator stays editable and runs offline after relaunch', async () => {
  const { evaluateCalculator, formatReading } = await import('../core.mjs');
  const calculator = createTask({
    kind: 'calculator', title: 'Reading plan',
    inputs: [{ id: 'pages', label: 'Pages', value: 150 }, { id: 'speed', label: 'Reading speed', unit: 'pages/h', value: 30 }],
    results: [{ label: 'Time needed', tokens: ['pages', 'speed', '/'], unit: 'h' },
      { label: 'Pages left after one hour', tokens: ['pages', 'speed', '-', 0, 'max'], unit: 'pages' }],
  }, 'Plan my reading time with adjustable speed');
  const restored = JSON.parse(JSON.stringify(calculator));
  assert.equal(taskValue(restored), '5 h');
  restored.inputs[1].value = 50;
  const [time, left] = evaluateCalculator(restored);
  assert.equal(formatReading(time), '3 h');
  assert.equal(left.value, 100);
  assert.equal(validateTask(restored), true);
  for (const tokens of [['__proto__'], ['pages', 'speed', 'eval'], ['+'], ['pages', 'speed'], ['pages', 0, '/'],
    [100], ['pages', 'abs', 'round', 'floor', 'ceil', 'sqrt', -1, 'sqrt', '+']]) {
    assert.equal(validateTask({ ...restored, results: [{ label: 'Bad formula', tokens }] }), false);
  }
  restored.inputs[1].value = 0;
  assert.equal(validateTask(restored), false);
  assert.throws(() => evaluateCalculator(restored), /finite/);
});

test('unclear commands do not start an unrelated task', () => {
  for (const prompt of ['Do not set a timer for 4 minutes', 'Pause the timer for 5 minutes',
    'Play a game', '听说今天有台风', 'Play jazz and start a timer for 2 minutes', '不要倒计时五分钟']) {
    assert.equal(parseRequest(prompt), null, prompt);
  }
});
