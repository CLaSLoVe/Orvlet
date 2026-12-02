import { button, node } from './elements.mjs';

const dates = new Intl.DateTimeFormat(undefined, { dateStyle:'medium', timeStyle:'short' });
const roles = { user:'You', assistant:'Orvlet', tool:'Verified result' };

export async function renderTaskHistory(container, taskId, api, onError) {
  try {
    const turns = await api.taskHistory(taskId);
    const rows = turns.map(turn => {
      const item = node('div','fields');
      item.append(node('span','explanation',roles[turn.role]+' · '+dates.format(turn.at)), node('p','message',turn.text));
      return item;
    });
    container.replaceChildren(...(rows.length ? rows : [node('p','explanation','No saved messages.')]));
  } catch (error) { onError(error); }
}

export async function renderMemorySettings(container, api, onError) {
  try {
    const [items, enabled] = await Promise.all([api.reviewMemory(), api.memoryEnabled()]);
    const content = node('div','fields');
    const setting = node('label','check');
    const toggle = node('input');
    toggle.type = 'checkbox';
    toggle.checked = enabled;
    toggle.addEventListener('change', async () => {
      toggle.disabled = true;
      try { await api.setMemoryEnabled(toggle.checked); window.dispatchEvent(new CustomEvent('orvlet-history',{detail:toggle.checked})); }
      catch (error) { toggle.checked = !toggle.checked; onError(error); }
      finally { toggle.disabled = false; }
    });
    setting.append(toggle, ' Save task history');
    content.append(setting);
    if (!items.length) content.append(node('p','explanation','No saved memory.'));
    for (const [kind,label] of [['conversation','Conversations'],['fact','Task memory'],['site','Website experience']]) {
      const rows = items.filter(item => item.kind===kind);
      if (!rows.length) continue;
      content.append(node('h3','result-label',label));
      for (const item of rows) {
        const details = node('details','fields');
        const summary = node('summary','task-name',item.title);
        details.append(summary, node('p','explanation',item.detail+' · '+dates.format(item.updated)));
        if (kind==='conversation') {
          const history = node('div','fields');
          details.append(history);
          details.addEventListener('toggle', () => {
            if (details.open) renderTaskHistory(history,item.taskId,api,onError);
          });
        }
        const remove = button(kind==='conversation' ? 'Clear conversation' : 'Forget','subtle-button', async () => {
          try {
            if (kind==='conversation') await api.clearMemory({ scope:'task',taskId:item.taskId });
            else await api.forgetMemory({ id:item.id });
            await renderMemorySettings(container,api,onError);
          } catch (error) { onError(error); }
        });
        details.append(remove);
        content.append(details);
      }
    }
    if (items.length) {
      const actions = node('div','actions');
      for (const [scope,label] of [['sites','Clear website experience'],['all','Clear all memory']]) {
        if (scope==='sites' && !items.some(item=>item.kind==='site')) continue;
        const action = button(label,'subtle-button', async () => {
          try {
            await api.clearMemory({ scope });
            if(scope==='all'){window.dispatchEvent(new CustomEvent('orvlet-history',{detail:false}));window.dispatchEvent(new CustomEvent('orvlet-history',{detail:enabled}));}
            await renderMemorySettings(container,api,onError);
          } catch (error) { onError(error); }
        });
        actions.append(action);
      }
      content.append(actions);
    }
    container.replaceChildren(content);
  } catch (error) { onError(error); }
}
