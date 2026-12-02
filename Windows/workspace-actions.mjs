import {runTaskCode} from './task-code.cjs';
import {validWorkspace,readFields} from './workspace.mjs';
export async function applyWorkspace(card,action,values,signal) {
  const input=readFields(card,values), state={...card.state,...input};
  const button=action&&card.actions.find(a=>a.key===action);
  if(action&&!button) throw Error('This control is no longer available.');
  const code=button?button.code:card.initialize;
  if(code) {
    const patch=await runTaskCode(code,input,state,{signal});
    if(!patch || typeof patch!=='object' || Array.isArray(patch)) throw Error('The calculation must return named results.');
    for (const [key,value] of Object.entries(patch)) {
      if (['constructor','prototype','__proto__'].includes(key)) throw Error('Invalid state key.');
      state[key]=value;
    }
  }
  const result={...card,state};
  if(!validWorkspace(result)) throw Error('The task calculation produced invalid or oversized state.');
  return result;
}
