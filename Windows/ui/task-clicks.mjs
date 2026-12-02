// Chromium counts clicks using the OS interval. Keep the first click from
// changing the layout underneath a second click or a drag.
export function taskClicks(doc) {
  let pending;
  let interval = 500;
  const cancel = () => { clearTimeout(pending); pending = undefined; };
  for (const event of ['pointerdown', 'dragstart', 'contextmenu', 'keydown']) {
    doc.addEventListener(event, cancel, true);
  }
  doc.defaultView.addEventListener('blur', cancel);
  return {
    cancel,
    setInterval(ms) { if (ms > 0 && ms <= 5000) interval = ms; },
    bind(button, single, double) {
      button.addEventListener('click', event => {
        cancel();
        if (event.detail === 0) single();
        else if (event.detail === 1) {
          pending = setTimeout(() => { if (button.getClientRects().length) single(); }, interval);
        }
      });
      button.addEventListener('dblclick', () => { cancel(); double(); });
    },
  };
}

export function hasOriginalSource(task) {
  return ['browser', 'link', 'music', 'document', 'calendar', 'weather', 'data', 'currency'].includes(task.kind);
}
