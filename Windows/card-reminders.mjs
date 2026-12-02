export function validRule(rule) {
  if (rule?.intensity !== undefined && !['gentle','standard','strong'].includes(rule.intensity)) return false;
  if (!rule || typeof rule !== 'object' || typeof rule.message !== 'string' || !rule.message.trim() || rule.message.length>240 ||
      typeof rule.label !== 'string' || !rule.label.trim() || rule.label.length>80 ||
      !['soundOnly','brief','untilAcknowledged','whileCondition'].includes(rule.delivery)) return false;
  if (rule.condition==='changed') return rule.delivery!=='whileCondition';
  if (rule.condition==='equals') return typeof rule.value==='string' && rule.value.length<=240;
  return ['atLeast','atMost'].includes(rule.condition) && typeof rule.value==='number' && Number.isFinite(rule.value);
}

// Only transitions between actual observations trigger a reminder. An
// acknowledgement while the condition holds stays acknowledged until re-entry.
export function reminderChange(rule, before, after) {
  if (!validRule(rule) || before===undefined || after===undefined || before===after) return;
  if (rule.condition==='changed') return 'deliver';
  function matches(value) {
    if (rule.condition==='equals') return String(value) === rule.value;
    if (typeof value!=='number' || !Number.isFinite(value)) return;
    return rule.condition==='atLeast' ? value>=rule.value : value<=rule.value;
  }
  const prior=matches(before), current=matches(after);
  if (prior===false && current===true) return 'deliver';
  if (current===false && rule.delivery==='whileCondition') return 'withdraw';
}
