import { currencyChoices, taskValue, validateTask } from '../core.mjs';
import { button, errorText, field, icon, node } from './elements.mjs';

const names = new Intl.DisplayNames(['en'], { type: 'currency' });
const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });

function selectCurrency(label, name, code) {
  const field = node('label', '', label);
  const select = node('select');
  select.name = name;
  for (const currency of currencyChoices)
    select.append(new Option(currency + ' (' + names.of(currency) + ')', currency));
  select.value = code;
  field.append(select);
  return field;
}

export function currencyEditor(form, task, currentTask, storeQuote) {
  const amount = field('Amount', 'amount', task.amount, 'number');
  Object.assign(amount.lastChild, { min: '0', step: 'any', required: true });
  const currencies = node('div', 'currency-pair');
  const from = selectCurrency('From', 'from', task.from);
  const to = selectCurrency('To', 'to', task.to);
  const swap = button('', 'icon-button', () => {
    const current = from.lastChild.value;
    from.lastChild.value = to.lastChild.value;
    to.lastChild.value = current;
    preview();
  });
  swap.setAttribute('aria-label', 'Swap currencies');
  swap.title = 'Swap currencies';
  swap.append(icon('currency'));
  currencies.append(from, swap, to);

  const reading = node('div', 'reading');
  const label = node('span', 'result-label', 'Converted amount');
  const output = node('output', 'result-number');
  reading.append(label, output);
  const source = node('div', 'rate-source');
  const date = node('span', 'explanation');
  const status = node('p', 'message');
  status.setAttribute('role', 'status');
  let loading = false;
  const refresh = button('Refresh', 'subtle-button', async () => {
    const card = currentTask();
    if (!card || loading) return;
    loading = true;
    preview();
    status.textContent = 'Refreshing rate…';
    try {
      const quote = await window.orvlet.rate({ from: card.from, to: card.to });
      const latest = currentTask();
      if (!form.isConnected || !latest || latest.from !== card.from || latest.to !== card.to) return;
      const updated = { ...latest, quote };
      if (!validateTask(updated)) throw new Error('The source returned an invalid rate.');
      storeQuote(updated);
      status.textContent = '';
    } catch (error) {
      status.textContent = 'Refresh failed. ' + errorText(error);
    } finally {
      loading = false;
      preview();
    }
  });
  source.append(date, refresh);
  form.append(amount, currencies, reading, source, status);

  function preview() {
    const card = currentTask();
    if (!card) return;
    const samePair = from.lastChild.value === card.from && to.lastChild.value === card.to;
    const value = amount.lastChild.valueAsNumber;
    const draft = { ...card, amount: value };
    const valid = samePair && validateTask(draft) && Number.isFinite(value * card.quote.rate);
    output.textContent = valid ? taskValue(draft) : '—';
    date.textContent = samePair
      ? 'Frankfurter, ' + dateFormat.format(new Date(card.quote.date + 'T00:00:00Z'))
      : 'Save changes to get the new rate.';
    refresh.hidden = !samePair;
    refresh.disabled = loading;
  }
  form.addEventListener('input', preview);
  preview();

  return async function readChanges() {
    const card = currentTask();
    const values = () => ({
      amount: amount.lastChild.valueAsNumber, from: from.lastChild.value, to: to.lastChild.value,
    });
    const draft = values();
    let quote = card.quote;
    if (draft.from !== card.from || draft.to !== card.to) {
      status.textContent = 'Getting rate…';
      try {
        quote = await window.orvlet.rate({ from: draft.from, to: draft.to });
      } finally {
        status.textContent = '';
      }
      const current = values();
      if (current.from !== draft.from || current.to !== draft.to || current.amount !== draft.amount) return null;
    }
    return { ...draft, quote };
  };
}
