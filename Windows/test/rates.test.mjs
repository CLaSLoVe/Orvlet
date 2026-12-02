import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createTask, currencyChoices, currencySourceURL, parseRequest, taskValue, validateTask } from '../core.mjs';
import { fetchRate } from '../rates.mjs';
import { planRequest } from '../model.mjs';

const pair = { from: 'USD', to: 'HKD' };
const spec = { kind: 'currency', amount: 100, ...pair };
const serviceQuote = date => ({ base: 'USD', quote: 'HKD', rate: 7.78, date });

test('Windows follows the shared Frankfurter recipe and both selector lists', async () => {
  const recipes = JSON.parse(await readFile(new URL('../../Orvlet/Resources/methods.json', import.meta.url), 'utf8'));
  const source = recipes.find(recipe => recipe.source.card?.kind === 'currency').source;
  assert.deepEqual(currencyChoices, source.controls.find(control => control.key === 'fromCurrency').options);
  assert.deepEqual(currencyChoices, source.controls.find(control => control.key === 'toCurrency').options);
  assert.equal(currencySourceURL('USD', 'HKD'), source.url.replace('{fromCurrency}', 'USD').replace('{toCurrency}', 'HKD'));
});

test('English and Chinese currency requests preserve amount and conversion direction', () => {
  for (const prompt of ['Convert 100 USD to HKD', 'exchange USD 100 into HKD', '把100美元换成港币', '100 美元兑港币']) {
    assert.deepEqual(parseRequest(prompt), spec, prompt);
  }
  assert.deepEqual(parseRequest('Convert HK$4.25 to CNY'), { kind: 'currency', amount: 4.25, from: 'HKD', to: 'CNY' });
  assert.equal(parseRequest('Convert 100 kilometers to miles'), null);
});

test('fresh rate has exact source identity; editing the amount works offline after restart', async t => {
  const date = new Date().toISOString().slice(0, 10);
  const call = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.frankfurter.dev/v2/rate/USD/HKD');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.deepEqual(options.headers, { Accept: 'application/json' });
    return Response.json(serviceQuote(date));
  });
  const quote = await fetchRate(pair);
  const original = createTask({ ...spec, quote }, 'Convert 100 USD to HKD');
  assert.equal(original.title, 'USD → HKD');
  assert.equal(taskValue(original), '778.00 HKD');
  const restored = JSON.parse(JSON.stringify(original));
  restored.amount = 40;
  assert.equal(taskValue(restored), '311.20 HKD');
  assert.equal(restored.quote.date, date);
  assert.equal(call.mock.calls.length, 1);
  assert.equal(validateTask({ ...restored, to: 'CNY' }), false);
  assert.equal(validateTask({ ...restored, quote: { ...quote, date: '2000-01-01' } }), true);
  assert.equal(validateTask({ ...restored, quote: { ...quote, date: '2025-02-30' } }), false);
  assert.throws(() => createTask(spec, 'Convert 100 USD to HKD'), /Fetch a reference rate/);
});

test('refresh rejects mismatched currencies, stale or impossible dates and unusable rates', async t => {
  const day = 86400000;
  const current = serviceQuote(new Date().toISOString().slice(0, 10));
  for (const invalid of [
    { base: 'EUR' }, { quote: 'TWD' }, { rate: -1 }, { rate: '7.8' }, { date: '2025-02-30' },
    { date: new Date(Date.now() - 6 * day).toISOString().slice(0, 10) },
    { date: new Date(Date.now() + 3 * day).toISOString().slice(0, 10) },
  ]) {
    const call = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...current, ...invalid }));
    await assert.rejects(fetchRate(pair));
    call.mock.restore();
  }
  const call = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  await assert.rejects(fetchRate(pair), /HTTP 404/);
  await assert.rejects(fetchRate({ from: 'USD', to: '../admin' }), /supported currency/);
  assert.equal(call.mock.calls.length, 1);
});

test('the model supplies parameters while the host owns the verified quote', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: JSON.stringify({ ...spec, quote: serviceQuote('1900-01-01') }) } }],
  }));
  const planned = await planRequest('What would my US cash cover in Hong Kong?', { endpoint: 'https://example.org', model: 'fixture' });
  assert.deepEqual(planned, spec);
});
