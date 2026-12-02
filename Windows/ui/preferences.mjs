const names = ['General','Appearance','Models','Access','Data'];
const byId = id => document.getElementById(id);
const form = () => byId('model-form');

export async function installPreferences(api,showError) {
  const tabs = byId('settings-tabs');
  let selected = 0, profiles, active;
  const notify = state => {
    window.orvletPreferences = state;
    document.documentElement.style.colorScheme = state.appearance==='system'?'light dark':state.appearance;
    document.documentElement.dataset.theme = state.theme;
    document.documentElement.dataset.motion = state.reduceMotion ? 'reduced' : 'system';
    for (const el of document.querySelectorAll('[data-pref]')) {
      const value=state[el.dataset.pref];
      if (el.type === 'checkbox') el.checked=value;
      else if (el.type === 'radio') el.checked=el.value===value;
      else el.value=value;
      if (el.nextElementSibling?.tagName==='OUTPUT') el.nextElementSibling.textContent =
        el.dataset.pref==='inactiveStackOpacity' ? Math.round(value*100)+'%' : value;
    }
    byId('resume-on-launch').disabled=!state.restoreLastSession;
    window.dispatchEvent(new CustomEvent('orvlet-preferences',{detail:state}));
  };
  notify(await api.preferences());
  for (const el of document.querySelectorAll('[data-pref]')) el.addEventListener('change',async()=>{
    try {
      const value=el.type==='checkbox' ? el.checked : el.type==='range' ? Number(el.value) : el.value.trim();
      notify(await api.updatePreferences({[el.dataset.pref]:value}));
    } catch(error) { notify(await api.preferences()); showError(error); }
  });
  function select(index) {
    selected=index;
    for (const [i,tab] of [...tabs.children].entries()) {
      tab.tabIndex=i===index?0:-1;
      tab.setAttribute('aria-selected',i===index);
      byId(tab.getAttribute('aria-controls')).hidden=i!==index;
    }
  }
  names.forEach((name,i)=>{
    const b=document.createElement('button');
    b.type='button'; b.textContent=name; b.role='tab'; b.id='tab-'+name.toLowerCase();
    b.setAttribute('aria-controls','settings-'+name.toLowerCase());
    b.onclick=()=>select(i);
    tabs.append(b);
  });
  tabs.onkeydown=e=>{
    const delta={ArrowRight:1,ArrowLeft:-1}[e.key];
    if (!delta) return;
    e.preventDefault(); select((selected+delta+names.length)%names.length); tabs.children[selected].focus();
  };
  select(0);
  const fields=form().elements;
  function provider(endpoint) {
    if (!endpoint) return 'gpt';
    try { return new URL(endpoint).origin==='https://api.openai.com'?'gpt':'custom'; }
    catch { return 'custom'; }
  }
  const preset = () => fields.provider.value==='gpt';
  function providerChanged(reset) {
    const gpt=preset();
    byId('custom-endpoint').hidden=gpt;
    byId('custom-protocol').hidden=gpt;
    byId('advanced-model').hidden=gpt;
    byId('ultrafast-setting').hidden=!gpt || !['gpt-6.2-sol','gpt-6.2-astra','gpt-6.1-sol','gpt-6-astra'].includes(fields.model.value);
    if (reset) {
      fields.endpoint.value=gpt?'https://api.openai.com/v1':'';
      fields.model.value=gpt?'gpt-6.2-sol':'';
      fields.protocol.value=gpt?'responses':'auto';
      fields.key.value='';
      fields.key.placeholder='API key';
      providerChanged(false);
    }
  }
  function fill(id) {
    active=id;
    const row=profiles.items.find(c=>c.id===id);
    fields.connectionId.value=id;
    fields.connectionName.value=row?.name||'';
    fields.endpoint.value=row?.endpoint||'https://api.openai.com/v1';
    fields.model.value=row?.model||(!row?.endpoint?'gpt-6.2-sol':'');
    fields.protocol.value=row?.protocol||'auto';
    const opts=row?.options||{};
    fields.exactURL.checked=Boolean(opts.exactURL);
    for(const k of ['authentication','authHeader','authPrefix','maxTokens','temperature','timeout']) fields[k].value=opts[k]??(k==='authentication'?'auto':'');
    fields.parameters.value=Object.keys(opts.parameters||{}).length ? JSON.stringify(opts.parameters) : '';
    fields.headers.value='';
    fields.headers.placeholder=row?.hasHeaders?'Saved headers':'{}';
    fields.clearHeaders.checked=false; fields.clearHeaders.closest('label').hidden=!row?.hasHeaders;
    fields.ultrafast.checked=Boolean(row?.ultrafast);
    fields.key.value='';
    fields.key.placeholder=row?.hasKey?'Saved key':'API key';
    fields.provider.value=provider(fields.endpoint.value);
    providerChanged(false);
    byId('remove-connection').hidden=!row || row.id===profiles.active;
    byId('connection-result').textContent='';
  }
  async function refresh() {
    profiles=await api.connections();
    fields.connectionId.replaceChildren(...profiles.items.map(c=>new Option(c.name,c.id)),new Option('New connection…','new'));
    fill(profiles.active);
  }
  fields.connectionId.onchange=()=>fill(fields.connectionId.value);
  fields.provider.onchange=()=>{
    const next=fields.provider.value;
    const saved=profiles.items.find(row=>row.endpoint && provider(row.endpoint)===next);
    if(saved) { fill(saved.id);return; }
    if(profiles.items.find(row=>row.id===active)?.endpoint) fill('new');
    fields.provider.value=next;
    providerChanged(true);
  };
  fields.model.oninput=()=>providerChanged(false);
  byId('test-connection').onclick=async e=>{
    const button=e.currentTarget;button.disabled=true;
    try {
      await api.testConnection({id:active,endpoint:fields.endpoint.value,key:fields.key.value,model:fields.model.value,protocol:fields.protocol.value,...advanced()});
      byId('connection-result').textContent='Connected';
    } catch(error) {byId('connection-result').textContent=error.message.replace(/^.*?Error: /,'');}
    finally {button.disabled=false;}
  };
  byId('remove-connection').onclick=async()=>{try {await api.removeConnection(active);await refresh();} catch(e){showError(e);}};
  byId('check-access').onclick=async e=>{
    const button=e.currentTarget,result=byId('access-result');
    button.disabled=true;button.textContent='Checking…';
    try {
      const state=await api.checkAccess();
      const names={model:'Main model',storage:'Local saves',shortcut:'Keyboard shortcut',calendar:'Calendar'};
      result.replaceChildren();
      for(const [key,label] of Object.entries(names)){
        const name=document.createElement('dt'),value=document.createElement('dd');
        name.textContent=label;value.textContent=state[key];result.append(name,value);
      }
      result.hidden=false;
    } catch(error){showError(error);}
    finally{button.disabled=false;button.textContent='Check again';}
  };
  byId('copy-diagnostics').onclick=async()=>{try {await api.copyDiagnostics(); byId('diagnostics-result').textContent='Copied';} catch(e){showError(e);}};
  byId('clear-web-cache').onclick=async()=>{
    const b=byId('clear-web-cache');
    if (!byId('cancel-clear-cache').hidden) {
      b.disabled=true;
      try {await api.clearWebCache(); byId('cache-result').textContent='Cache cleared';}
      catch(e){showError(e);} finally {b.disabled=false; resetCache();}
    } else {b.textContent='Confirm clear';byId('cancel-clear-cache').hidden=false;}
  };
  function resetCache(){byId('clear-web-cache').textContent='Clear web cache';byId('cancel-clear-cache').hidden=true;}
  byId('cancel-clear-cache').onclick=resetCache;
  const clearInterfaces=byId('clear-interfaces'),cancelInterfaces=byId('cancel-clear-interfaces');
  function resetInterfaces(){clearInterfaces.textContent='Clear saved interfaces';cancelInterfaces.hidden=true;}
  cancelInterfaces.onclick=resetInterfaces;
  clearInterfaces.onclick=async()=>{
    if(cancelInterfaces.hidden) {
      clearInterfaces.textContent='Confirm clear';cancelInterfaces.hidden=false;return;
    }
    clearInterfaces.disabled=cancelInterfaces.disabled=true;
    try {await api.clearInterfaces();byId('interfaces-result').textContent='Saved interfaces cleared';}
    catch(error){clearInterfaces.disabled=false;showError(error);}
    finally {resetInterfaces();cancelInterfaces.disabled=false;}
  };
  function advanced() {
    if (preset()) return {options:{},headers:'',clearHeaders:true};
    const options={exactURL:fields.exactURL.checked};
    for(const k of ['authentication','authHeader','authPrefix','maxTokens','temperature','timeout','parameters']) options[k]=fields[k].value;
    return {options,headers:fields.headers.value.trim(),clearHeaders:fields.clearHeaders.checked};
  }
  return {async open(){
    select(0);resetCache();resetInterfaces();
    byId('interfaces-result').textContent='';
    clearInterfaces.disabled=(await api.savedInterfaces())===0;
    await refresh();
  },refresh,advanced};
}
