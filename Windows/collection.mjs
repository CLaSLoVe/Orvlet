// The renderer edits cards while requests can finish in the desktop process.
// Merge only fields that the renderer actually changed since its last snapshot.
export function mergeCardEdits(current, before, after) {
  const old = new Map(before.map(task => [task.id, task]));
  const next = new Map(after.map(task => [task.id, task]));
  const cards = new Map(current.map(task => [task.id, task]));
  for (const id of old.keys()) if (!next.has(id)) cards.delete(id);
  for (const [id, task] of next) {
    const original = old.get(id);
    if (!original) {
      if (!cards.has(id)) cards.set(id, task);
      continue;
    }
    if (!cards.has(id)) continue;
    const updated = { ...cards.get(id) };
    for (const field of new Set([...Object.keys(original), ...Object.keys(task)])) {
      if (JSON.stringify(original[field]) === JSON.stringify(task[field])) continue;
      if (Object.hasOwn(task, field)) updated[field] = task[field];
      else delete updated[field];
    }
    cards.set(id, updated);
  }
  const existingOrder = before.filter(c => next.has(c.id)).map(c => c.id);
  const desiredOrder = after.filter(c => old.has(c.id)).map(c => c.id);
  if (existingOrder.some((id, index) => id !== desiredOrder[index])) {
    return [...cards.values()].filter(c => !next.has(c.id)).concat(after.map(c => cards.get(c.id)).filter(Boolean));
  }
  const result = current.filter(c => cards.has(c.id)).map(c => cards.get(c.id));
  const known = new Set(result.map(c => c.id));
  let anchor;
  for (const task of [...after].reverse()) {
    if (!cards.has(task.id)) continue;
    if (!known.has(task.id)) result.splice(anchor ? result.indexOf(anchor) : result.length, 0, cards.get(task.id));
    anchor = cards.get(task.id);
  }
  return result;
}
