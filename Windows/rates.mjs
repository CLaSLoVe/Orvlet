import { currencySourceURL, validQuote } from './core.mjs';

// The shared Frankfurter recipe allows five days for weekends and publication holidays.
const maximumAgeMs = 5 * 86400000;

export async function fetchRate({ from, to }, signal) {
  const url = currencySourceURL(from, to);
  let response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json' }, credentials: 'omit', redirect: 'error',
      cache: 'no-store', signal: signal ? AbortSignal.any([signal,AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
    });
  } catch {
    signal?.throwIfAborted();
    throw new Error('Could not reach Frankfurter for the reference rate.');
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Frankfurter could not supply ' + from + ' to ' + to + ' (HTTP ' + response.status + ').');
  }
  let value;
  try { value = await response.json(); } catch { throw new Error('Frankfurter returned unreadable rate data.'); }
  const quote = { from: value?.base, to: value?.quote, rate: value?.rate, date: value?.date };
  if (!validQuote(quote, from, to)) throw new Error('Frankfurter returned an invalid rate, source date or currency pair.');
  const ageMs = Date.now() - Date.parse(quote.date + 'T00:00:00Z');
  if (ageMs > maximumAgeMs || ageMs <= -86400000) throw new Error('The source date is outside the reference rate freshness window.');
  return quote;
}
