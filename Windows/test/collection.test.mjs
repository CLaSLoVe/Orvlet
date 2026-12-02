import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeCardEdits } from '../collection.mjs';

const tea = { id: 'tea', title: 'Tea', deadline: 20, durationMs: 20, receipt: { status: 'loading' } };
const pasta = { id: 'pasta', title: 'Pasta' };
const note = { id: 'note', title: 'Shopping list' };

test('editing a title preserves a concurrent verified result, a new card and a host reorder', () => {
  const before = [tea, pasta];
  const verified = { ...tea, deadline: null, receipt: { status: 'done', evidence: 'Complete' } };
  const current = [note, pasta, verified];
  const renamed = { ...tea, title: 'Green tea' };
  const after = [renamed, pasta];
  assert.deepEqual(mergeCardEdits(current, before, after), [note, pasta, { ...verified, title: 'Green tea' }]);
  assert.equal(current[2].title, 'Tea');
});

test('a stale edit cannot recreate a card removed by the host; an explicit drag keeps new host cards', () => {
  assert.deepEqual(mergeCardEdits([pasta], [tea, pasta], [{ ...tea, title: 'Green tea' }, pasta]), [pasta]);
  assert.deepEqual(mergeCardEdits([note, tea, pasta], [tea, pasta], [pasta, tea]), [note, pasta, tea]);
});

test('deleting a card preserves the host order of the remaining cards', () => {
  assert.deepEqual(mergeCardEdits([note, pasta, tea], [tea, pasta, note], [tea, note]), [note, tea]);
});
