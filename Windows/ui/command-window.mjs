// Keep one live command form (including composition, draft and history) when
// the task shelf or pinned card stays on screen beside the command window.
export function createCommandWindow(api) {
  let popup, slots=[], observer;
  function syncAppearance() {
    if (!popup || popup.closed) return;
    popup.document.documentElement.style.colorScheme=document.documentElement.style.colorScheme;
    popup.document.documentElement.dataset.theme=document.documentElement.dataset.theme||'iris';
  }
  function close() {
    if(!popup) return;
    observer?.disconnect();
    window.removeEventListener('orvlet-preferences',syncAppearance);
    const old=popup; popup=null;
    for(const [marker,element] of slots) marker.replaceWith(element);
    slots=[];
    if(!old.closed) old.close();
  }
  function open() {
    if(popup&&!popup.closed) return true;
    const child=window.open('about:blank','orvlet-command');
    if(!child) return false;
    popup=child;
    try {
      const doc=child.document;
      doc.title='Ask Orvlet';
      doc.documentElement.lang=document.documentElement.lang;
      syncAppearance();
      window.addEventListener('orvlet-preferences',syncAppearance);
      const css=doc.createElement('link');
      css.rel='stylesheet';css.href=new URL('style.css',location.href).href;
      doc.body.dataset.shell='compose';
      const symbols=document.querySelector('.symbols');
      if(symbols)doc.body.append(symbols.cloneNode(true));
      const main=doc.createElement('main'); doc.body.append(main);
      for(const id of ['composer','error']){
        const element=document.getElementById(id), marker=document.createComment('command '+id);
        element.replaceWith(marker); slots.push([marker,element]);main.append(element);
      }
      doc.addEventListener('keydown',e=>{
        if(!e.isComposing && (e.key==='Escape'||(e.ctrlKey&&e.key.toLowerCase()==='w'))) {
          e.preventDefault();api.capsuleAction('close-command');
        }
      });
      observer=new child.ResizeObserver(()=>api.fitCommand(Math.ceil(main.getBoundingClientRect().height)));
      css.onload=()=>{ if(popup===child && !child.closed) observer.observe(main); };
      doc.head.append(css);
      return true;
    } catch(error){close();throw error;}
  }
  return {open,close,get active(){return Boolean(popup&&!popup.closed);},
    find:selector=>popup&&!popup.closed?popup.document.querySelector(selector):null};
}
