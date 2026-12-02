const { ipcRenderer } = require('electron');

window.addEventListener('DOMContentLoaded', () => {
  const header = document.getElementById('source-header');
  const form = document.getElementById('source-navigation');
  const address = document.getElementById('address');
  let current = '';
  let options = false;
  let editing = false;
  let actionVersion = 0;

  function focusAddress() {
    if (address && !options) { address.focus(); address.select(); }
  }
  async function act(action, draft) {
    const version = ++actionVersion;
    try {
      await ipcRenderer.invoke('panel:action', action, draft);
      if (version === actionVersion && action === 'navigate') address.blur();
    } catch (error) {
      if (version !== actionVersion || !address || options) return;
      focusAddress();
      address.setCustomValidity(error.message.replace(/^.*?Error: /, ''));
      address.reportValidity();
    }
  }
  function headerButton(id, label, path, action) {
    const button = document.createElement('button');
    button.id = id;
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="' + path + '"/></svg>';
    button.onclick = event => { if (event.isTrusted) void act(action); };
    return button;
  }
  const card = headerButton('card','Show card','M3 5.5 8 10l5-4.5','detail');
  const tasks = headerButton('tasks','Tasks','m1.6 5.1 6.4-3.5 6.4 3.5L8 8.6zM1.8 8.2 8 11.6l6.2-3.4M1.8 11.3 8 14.6l6.2-3.3','shelf');
  const title = document.createElement('h1');
  title.id = 'source-title';
  header.append(card,title,tasks);
  const optionsReload = form && headerButton('options-reload','Reload','M13.3 7A5.4 5.4 0 1 0 12 12M13.4 2.9v4.3H9.1','reload');
  if (optionsReload) {
    optionsReload.hidden = true;
    header.insertBefore(optionsReload,tasks);
  }

  document.addEventListener('keydown', event => {
    if (!event.isTrusted || event.isComposing || event.defaultPrevented) return;
    const plain = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
    if (event.key === 'Escape' && plain) {
      event.preventDefault();
      if (editing) address.blur();
      else void act('shelf');
    } else if (address && !options && event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && event.key.toLowerCase() === 'l') {
      event.preventDefault();
      focusAddress();
    } else if (address && !options && event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey && ['ArrowLeft','ArrowRight'].includes(event.key)) {
      event.preventDefault();
      const direction = event.key === 'ArrowLeft' ? 'back' : 'forward';
      if (!event.repeat) {
        address.blur();
        void act(direction);
      }
    }
  });
  if (form) {
    address.onfocus = () => { editing = true; actionVersion++; };
    address.oninput = () => { actionVersion++; address.setCustomValidity(''); };
    address.onblur = () => { editing = false; address.setCustomValidity(''); address.value = current; };
    form.onsubmit = event => {
      event.preventDefault();
      if (event.isTrusted && !options) void act('navigate', address.value);
    };
    for (const action of ['back','forward','reload','external']) {
      document.getElementById(action).onclick = event => { if (event.isTrusted) void act(action); };
    }
    ipcRenderer.on('panel:focus-address',focusAddress);
  }
  ipcRenderer.on('panel:state', (_event, state) => {
    document.documentElement.style.colorScheme = ['light','dark'].includes(state.appearance) ? state.appearance : 'light dark';
    document.documentElement.dataset.theme = state.theme || 'iris';
    options = Boolean(state.options);
    card.hidden = options;
    title.textContent = state.title;
    title.title = state.title;
    tasks.title = options ? 'Back to settings' : 'Tasks';
    tasks.setAttribute('aria-label',tasks.title);
    if (!form) return;
    current = state.address;
    form.hidden = options;
    optionsReload.hidden = !options;
    document.getElementById('back').disabled = !state.back;
    document.getElementById('forward').disabled = !state.forward;
    document.getElementById('external').disabled = !current;
    if (!editing) address.value = current;
  });
});
