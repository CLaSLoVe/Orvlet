const shortcuts = ['Alt+Space','Ctrl+Alt+Space','Ctrl+Shift+Space'];
function registerShortcut(globalShortcut, compose, preferred='Alt+Space') {
  const first=preferred.replace(/Control/g,'Ctrl');
  const order=first===shortcuts[0] ? shortcuts.slice(0,2) : [first,...shortcuts.slice(0,2).filter(key=>key!==first)];
  return order.find(key=>shortcuts.includes(key) && globalShortcut.register(key,compose)) || null;
}
function addTaskMenuItem(globalShortcut, compose) {
  const shortcut=registerShortcut(globalShortcut,compose);
  return {label:shortcut ? 'Add a task   '+shortcut : 'Add a task',click:compose};
}
module.exports={registerShortcut,addTaskMenuItem};
