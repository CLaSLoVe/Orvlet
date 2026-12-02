import { taskClicks } from './task-clicks.mjs';
const api=window.capsule, rows=document.querySelector('#rows');
const clicks=taskClicks(document);
const command=(...args)=>api.command(...args).catch(console.error);
document.querySelector('#shelf').onclick=()=>command('shelf');
document.querySelector('#ask').onclick=()=>command('compose');
document.addEventListener('contextmenu',e=>{e.preventDefault();command('context',e.target.closest('.task')?.dataset.id);});
document.addEventListener('pointerover',e=>{
  const item=e.target.closest('.item');
  if(item && !item.contains(e.relatedTarget)) command('hover',item.parentElement.dataset.id);
  else if(!item) command('enter');
});
document.documentElement.addEventListener('pointerleave',()=>command('leave'));
let drag=null;
rows.addEventListener('dragstart',e=>{
  drag=e.target.closest('.task')?.dataset.id;
  if(drag){e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',drag);command('enter');}
});
rows.addEventListener('dragover',e=>{if(drag && e.target.closest('.task')){e.preventDefault();e.dataTransfer.dropEffect='move';}});
rows.addEventListener('drop',e=>{e.preventDefault();const to=e.target.closest('.task')?.dataset.id;if(drag && to && drag!==to)command('move',drag,to);});
rows.addEventListener('dragend',()=>{drag=null;});
function row(task){
  const el=document.createElement('div');el.className='task';el.dataset.id=task.id;el.setAttribute('role','listitem');el.draggable=true;
  const open=document.createElement('button');open.className='item';
  const glyph=document.createElement('span');glyph.className='task-glyph';
  const copy=document.createElement('span');copy.className='copy';copy.append(document.createElement('strong'),document.createElement('em'));open.append(glyph,copy);
  clicks.bind(open,()=>command('detail',task.id),()=>command('source',task.id));
  const control=document.createElement('button');control.className='control';control.onclick=()=>command('control',task.id);
  el.append(open,control);return el;
}
const symbols={
  grid:'M2 2.5h4.5V7H2z M9.5 2.5H14V7H9.5z M2 9.5h4.5V14H2z M9.5 9.5H14V14H9.5z',
  timer:'M8 2a6 6 0 1 1-3.8 1.4 M8 1v2 M8 8 5.5 5',
  music:'M2 6.5v3 M5 4v8 M8 2v12 M11 4.5v7 M14 6v4',
  clock:'M8 1.5a6.5 6.5 0 1 0 .01 0z M8 4v4l2.8 1.6',
  browser:'M2 3h12v10H2z M2 6h12',calendar:'M2 3.5h12V14H2z M5 2v3 M11 2v3 M2 7h12',
  currency:'M2 5h11l-2.5-2.5 M14 11H3l2.5 2.5',
  weather:'M4 12.5a3 3 0 0 1-.3-6 4.2 4.2 0 0 1 8.1.5A2.8 2.8 0 0 1 12 12.5z',
  document:'M4 1.5h5.5L13 5v9.5H4z M9.5 1.5V5H13 M6.5 8h4 M6.5 10.5h3',
  bill:'M3 2h10v12l-2-1.3L9 14l-2-1.3L5 14l-2-1.3z M5.5 5.5h5 M5.5 8h3.5',
  link:'M6 10l4-4 M5 9l-1 1a2.3 2.3 0 0 0 3.2 3.2l2-2 M7 5l2-2a2.3 2.3 0 0 1 3.2 3.2L11 7.5',
  activity:'M4 2h8 M4 14h8 M5 2v2.5C5 6 7 7.5 8 8c1 .5 3 2 3 3.5V14 M11 2v2.5C11 6 9 7.5 8 8c-1 .5-3 2-3 3.5V14',
  stop:'M4 4h8v8H4z',pause:'M4 3h2.6v10H4z M9.4 3H12v10H9.4z',play:'m5 2.5 8 5.5-8 5.5z',
  restart:'M3 8a5 5 0 1 1 1.5 3.6M3 4v4h4',
};
function draw(element,name){
  if(element.dataset.symbol===name)return;
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 16 16');svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',symbols[name]||symbols.grid);
  if(['stop','play','pause'].includes(name)){path.setAttribute('fill','currentColor');path.setAttribute('stroke','none');}
  svg.append(path);element.replaceChildren(svg);element.dataset.symbol=name;
}

// Avoid showing identical ellipses when the distinguishing part of two names
// falls beyond the visible label. Keep each full title on the button for AT.
const textMeasure=document.createElement('canvas').getContext('2d');
function compactNames(tasks){
  for(const [index,el] of [...rows.children].entries()){
    const task=tasks[index], label=el.querySelector('strong');
    let name=task.title;
    const font=getComputedStyle(label);
    textMeasure.font=font.fontWeight+' '+font.fontSize+' '+font.fontFamily;
    let shared=0;
    for(const peer of tasks){
      if(peer.kind!==task.kind || peer.title===name)continue;
      let n=0;
      for(const letter of name){
        if(!peer.title.startsWith(letter,n))break;
        n+=letter.length;
      }
      const nextLetter=String.fromCodePoint(name.codePointAt(n) ?? 32);
      if(n>shared && textMeasure.measureText(name.slice(0,n)+nextLetter+'…').width>label.clientWidth)shared=n;
    }
    if(shared>0 && shared<name.length) {
      const prefix=name.slice(0,shared);
      const boundary=prefix.match(/.*[\s/_.-]/u)?.[0].length ?? shared;
      name='…'+name.slice(boundary);
    }
    if(label.textContent!==name)label.textContent=name;
  }
}
api.onState(state=>{
  clicks.setInterval(state.doubleClickInterval);
  const html=document.documentElement;
  html.dataset.theme=state.prefs.theme;
  html.classList.toggle('quiet',state.dimmed);
  html.classList.toggle('horizontal',state.prefs.compactLayout==='horizontal');
  html.style.colorScheme=['light','dark'].includes(state.prefs.appearance)?state.prefs.appearance:'light dark';
  const positions=new Map([...rows.children].map(el=>[el.dataset.id,el]));
  let index=0;
  for(const task of state.rows){
    const el=positions.get(task.id)||row(task);positions.delete(task.id);
    const [open,control]=el.children;
    open.setAttribute('aria-expanded',String(state.mode==='detail'&&state.selected===task.id));open.title=[task.title,task.value].filter(Boolean).join(', ');
    open.setAttribute('aria-label',open.title);
    draw(open.firstElementChild,task.activity?'activity':task.kind||'grid');
    const value=open.querySelector('em');
    if(value.textContent!==task.value)value.textContent=task.value;
    control.hidden=!task.control;
    if(task.control){control.title=task.control;control.setAttribute('aria-label',task.control);draw(control,task.symbol);}
    control.disabled=task.disabled;
    if(rows.children[index]!==el)rows.insertBefore(el,rows.children[index]||null);
    index++;
  }
  for(const el of positions.values())el.remove();
  compactNames(state.rows);
  const count=state.total-state.rows.length,badge=document.querySelector('small');
  badge.hidden=!count;badge.textContent=count>9?'9+':String(count);
});
