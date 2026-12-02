// Both functions run in the source's named isolated world, in the top frame.
function watchHistory() {
  if (window !== window.top || !['http:', 'https:'].includes(location.protocol)) return;
  window.addEventListener('keydown', event => {
    if (event.isTrusted && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'l') {
      event.preventDefault();
      window.orvletHistoryCommand('focus-address');
      return;
    }
    if (!event.isTrusted || !event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return;
    const direction = { ArrowLeft: 'back', ArrowRight: 'forward' }[event.key];
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) window.orvletHistoryCommand(direction);
  }, true);
  // Let the document consume Escape for editors, popovers and full-screen
  // playback before returning from an ordinary source page.
  window.addEventListener('keydown', event => {
    if (!event.isTrusted || event.isComposing || event.defaultPrevented || event.repeat || event.key !== 'Escape' ||
        event.altKey || event.ctrlKey || event.shiftKey || event.metaKey || document.fullscreenElement ||
        document.querySelector('dialog[open],:popover-open') ||
        event.target.closest?.('input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=dialog]')) return;
    window.orvletHistoryCommand('return-tasks');
  });
  window.addEventListener('contextmenu', event => {
    if (!event.isTrusted || event.shiftKey || getSelection()?.isCollapsed === false ||
        event.target.closest?.('input,textarea,select,[contenteditable]:not([contenteditable=false]),a[href],audio,video,img')) return;
    event.preventDefault();
    window.orvletHistoryCommand(JSON.stringify({ x: event.clientX, y: event.clientY }));
  }, true);
}

function presentHistory({ x, y, back, forward }) {
  window.orvletDismissHistory?.();
  const host = document.createElement('div');
  host.popover = 'auto';
  const shadow = host.attachShadow({ mode: 'closed' });
  const stylesheet = new CSSStyleSheet();
  stylesheet.replaceSync(`
    :host { all:initial !important; position:fixed !important; inset:auto !important;
      left:var(--orvlet-menu-x) !important; top:var(--orvlet-menu-y) !important;
      margin:0 !important; padding:4px !important; border:1px solid #d9d5cf !important;
      border-radius:8px !important; background:#faf9f6 !important; color:#35332f !important;
      box-shadow:0 3px 14px #39332a22 !important; color-scheme:light !important; }
    [role=menu] { min-width:174px; font:13px/1.4 "Segoe UI",system-ui,sans-serif; }
    button { all:unset; display:flex; box-sizing:border-box; gap:18px; justify-content:space-between;
      align-items:center; padding:5px 9px; width:100%; border-radius:4px; cursor:default; }
    button:is(:hover,:focus-visible):enabled { background:#eae7e1; }
    button:disabled { color:#95928c; }
    kbd { font:11px "Segoe UI",system-ui,sans-serif; color:inherit; opacity:.75; }
    @media (forced-colors:active) { button:focus-visible { outline:1px solid Highlight; } }
  `);
  shadow.adoptedStyleSheets = [stylesheet];
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Page history');
  menu.tabIndex = -1;
  shadow.append(menu);
  function close() { if (host.matches(':popover-open')) host.hidePopover(); host.remove(); }
  window.orvletDismissHistory = close;
  for (const [direction, label, key, enabled] of [['back', 'Back', 'Alt+←', back], ['forward', 'Forward', 'Alt+→', forward]]) {
    const item = document.createElement('button');
    item.type = 'button';
    item.setAttribute('role', 'menuitem');
    item.disabled = !enabled;
    item.append(document.createTextNode(label));
    const shortcut = document.createElement('kbd');
    shortcut.textContent = key;
    item.append(shortcut);
    item.onclick = event => {
      if (!event.isTrusted || !enabled) return;
      close();
      window.orvletHistoryCommand(direction);
    };
    menu.append(item);
  }
  menu.onkeydown = event => {
    if (!event.isTrusted) return;
    const enabled = [...menu.querySelectorAll('button:enabled')];
    if (event.key === 'Escape' || event.key === 'Tab') { close(); return; }
    if (!enabled.length || !['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const index = enabled.indexOf(shadow.activeElement);
    enabled[event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1
      : (index + (event.key === 'ArrowUp' ? -1 : 1) + enabled.length) % enabled.length].focus();
  };
  host.addEventListener('toggle', event => {
    if (event.newState === 'closed') { host.remove(); if (window.orvletDismissHistory === close) delete window.orvletDismissHistory; }
  });
  document.documentElement.append(host);
  host.showPopover();
  const rect = host.getBoundingClientRect();
  host.style.setProperty('--orvlet-menu-x', Math.max(0, Math.min(x, innerWidth - rect.width)) + 'px');
  host.style.setProperty('--orvlet-menu-y', Math.max(0, Math.min(y, innerHeight - rect.height)) + 'px');
  (menu.querySelector('button:enabled') || menu).focus({ preventScroll: true });
  return true;
}

module.exports = { watchHistory, presentHistory };
