const key = v=>typeof v==='string' && /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(v) && !['constructor','prototype','__proto__'].includes(v);
const label = s=>typeof s==='string' && s.trim().length>0 && s.length<=140;
const script = s=>typeof s==='string' && s.length<=32768;
export function validWorkspace(card) {
  const {fields,outputs,actions,state,initialize,compactKey}=card;
  if (!label(card.title) || !Array.isArray(fields) || fields.length>16 || !Array.isArray(outputs) || !outputs.length || outputs.length>16 ||
      !Array.isArray(actions) || actions.length>8 || !state || Array.isArray(state) || typeof state!=='object' ||
      JSON.stringify(state).length>64000 || !Object.keys(state).every(key) || (initialize!==undefined && !script(initialize))) return false;
  const validList=rows=>new Set(rows.map(row=>row?.key)).size===rows.length && rows.every(row=>row && key(row.key) && label(row.label));
  return validList(fields) && fields.every(f=>['text','number','checkbox','select','date','range'].includes(f.type) &&
    (f.type!=='select'||Array.isArray(f.options)&&f.options.length>0&&f.options.length<=64&&f.options.every(label)) &&
    (f.type!=='range'||[f.min,f.max].every(Number.isFinite)&&f.min<f.max)) &&
    validList(outputs) && outputs.every(o=>['value','list','table','bars','line'].includes(o.type||'value')) &&
    validList(actions) && actions.every(a=>script(a.code)) && outputs.some(o=>o.key===compactKey);
}
export function workspaceSpec(s) {
  return {title:s.title,kind:'workspace',fields:s.fields,outputs:s.outputs,actions:s.actions,state:structuredClone(s.state),
    initialize:s.initialize||'',compactKey:s.compactKey};
}
export function workspaceValue(card) {
  const value=card.state[card.compactKey];
  if(Array.isArray(value)) return String(value.length)+' items';
  return typeof value==='object' ? '' : String(value??'').slice(0,240);
}

export function readFields(card,input) {
  if (!input || typeof input!=='object' || Array.isArray(input)) throw Error('Invalid task inputs.');
  const fields={};
  for (const f of card.fields) {
    const v=input[f.key] ?? card.state[f.key];
    const good=f.type==='number'||f.type==='range'?Number.isFinite(v)&&(f.type!=='range'||v>=f.min&&v<=f.max)
      : f.type==='checkbox'?typeof v==='boolean':typeof v==='string'&&v.length<=16000&&(f.type!=='select'||f.options.includes(v));
    if(!good) throw Error('Check the value for '+f.label+'.');
    fields[f.key]=v;
  }
  return fields;
}
