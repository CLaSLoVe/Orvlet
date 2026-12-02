import { button, errorText, node } from './elements.mjs';

export function extensionSettings(container, api) {
  const disclosure = node('details','preference');
  disclosure.append(node('summary','', 'Browser extensions'));
  const panel = node('div','fields'), status = node('p','message');
  status.setAttribute('role','status');
  const login=node('label','check'),cookie=node('input');cookie.type='checkbox';
  login.append(cookie,node('span','','Remember website logins'));
  let startupValue;
  cookie.addEventListener('change',()=>run(async()=>{
    const prefs=await api.updatePreferences({rememberLogins:cookie.checked});
    window.orvletPreferences=prefs;
    if(prefs.rememberLogins!==startupValue) status.textContent='Restart Orvlet to apply browser changes.';
  }));
  disclosure.append(login,panel,status);
  container.append(disclosure);
  let review, removing, busy = false;

  async function run(action) {
    if (busy) return;
    busy = true;
    status.textContent = '';
    panel.inert = true;
    try { await action(); await render(); }
    catch (error) { status.textContent = errorText(error); }
    finally { panel.inert = false; busy = false; }
  }

  async function render() {
    if (review) {
      const {token, name, version, permissions, optionalPermissions} = review;
      const heading = node('strong','', name + ' ' + version);
      const access = node('div','fields');
      for (const [label,items] of [['Requested access',permissions],['Optional access',optionalPermissions]]) {
        if (!items.length) continue;
        const description = node('div','explanation',label), list = node('ul','extension-access');
        for (const value of items) list.append(node('li','',value));
        access.append(description,list);
      }
      const actions = node('div','actions');
      actions.append(button('Install','primary', () => run(async () => { await api.installExtension(token); review = null; })),
        button('Cancel','secondary', () => run(async () => { await api.cancelExtension(token); review = null; })));
      panel.replaceChildren(heading,access,actions);
      return;
    }

    const prefs=await api.preferences();
    cookie.checked=prefs.rememberLogins;
    startupValue??=prefs.rememberLogins;
    const items = await api.listExtensions();
    const rows = items.map(item => {
      const row = node('div','fields');
      row.dataset.extensionId = item.id;
      const label = node('label','check');
      const enabled = node('input');
      enabled.type = 'checkbox';
      enabled.checked = item.enabled;
      enabled.addEventListener('change', () => run(async () => {
        try { await api.enableExtension(item.id,enabled.checked); }
        catch (error) { enabled.checked = item.enabled; throw error; }
      }));
      const identifier = items.some(other => other.id !== item.id && other.name === item.name && other.version === item.version)
        ? ' · ' + item.shortDigest : '';
      label.append(enabled,node('span','',item.name + ' ' + item.version + identifier));
      const actions = node('div','actions');
      if (item.hasOptions && item.enabled) actions.append(button('Options','subtle-button', () => run(() => api.openExtension(item.id))));
      if (removing === item.id) actions.append(
        button('Confirm removal','secondary', () => run(async () => { await api.removeExtension(item.id); removing = null; })),
        button('Cancel','subtle-button', () => run(async () => { removing = null; })));
      else actions.append(button('Remove','subtle-button', () => run(async () => { removing = item.id; })));
      row.append(label,actions);
      return row;
    });
    const choose = button('Install extension…','secondary', () => run(async () => {
      removing = null;
      review = await api.chooseExtension();
    }));
    const actions = node('div','actions'); actions.append(choose);
    panel.replaceChildren(...rows,actions);
  }

  disclosure.addEventListener('toggle', () => {
    if (disclosure.open) run(async () => {});
  });
}
