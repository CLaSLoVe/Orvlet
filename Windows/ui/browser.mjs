import { node,button } from './elements.mjs';
import {compileWebMarkup} from '../web-markup.mjs';

function customLayout(task,control) {
  const {layout,readings}=task.receipt;
  const design=compileWebMarkup(layout.markup,layout.fields,layout.actions);
  if(!design)return null;
  const host=node('div','bound-web-surface');
  const shadow=host.attachShadow({mode:'open'});
  const sheet=new CSSStyleSheet();
  sheet.replaceSync(':host{display:block;contain:content;overflow:auto;max-height:320px;--accent:var(--tint)}*{box-sizing:border-box}section,header,footer,figure,p,h1,h2,h3,dl,dd,ul,ol{margin:0}section{display:grid;gap:6px}small,dt,figcaption{color:var(--muted)}strong{font-weight:600}button{font:inherit;color:var(--ink);background:var(--soft);border:1px solid var(--line);border-radius:8px;min-height:30px;padding:4px 9px;cursor:pointer}button:focus-visible{outline:2px solid var(--tint)}');
  for(const rule of design.rules)sheet.insertRule(rule,sheet.cssRules.length);
  shadow.adoptedStyleSheets=[sheet];
  const data=new Map([['title',task.title]]);
  layout.fields.forEach((f,i)=>{data.set('reading'+(i+1),readings[i]);data.set('label'+(i+1),f.label||f.role);});
  function element(e) {
    if(typeof e==='string')return document.createTextNode(e);
    const index=e.action ? layout.actions.findIndex((a,i)=>(a.key||'action'+(i+1))===e.action) : -1;
    const el=index>=0?control(layout.actions[index].label,index):node(e.tag);
    if(e.className)el.className=e.className;
    if(e.bind)el.textContent=data.get(e.bind);
    else if(index<0)el.append(...e.children.map(element));
    return el;
  }
  shadow.append(...design.tree.map(element));
  return {host,used:design.used};
}

export function renderBrowserDetail(container, task,invoke) {
  const receipt = task.receipt;
  if (!receipt) return;
  const group = node('div', 'reading');
  if(receipt.layout) {
    const controls=node('div','actions');
    const control=(label,index)=>button(label,'secondary',async e=>{
      const b=e.currentTarget;b.disabled=true;
      try{await invoke(index);}finally{b.disabled=false;}
    });
    const custom=customLayout(task,control);
    if(custom)group.append(custom.host);
    else for(const [i,field] of receipt.layout.fields.entries()) {
      group.append(node('span','result-label',field.label || (field.role==='page'?'From the page':field.role)),
        node('p','record-text',receipt.readings[i]));
    }
    controls.append(control('Refresh',null));
    receipt.layout.actions.forEach((a,i)=>{if(!custom?.used.has(a.key||'action'+(i+1)))controls.append(control(a.label,i));});
    group.append(controls);
  } else group.append(node('span','result-label',receipt.status==='handoff'?'Next step':'From the page'),node('p','record-text',receipt.text));
  const source = node('span', 'explanation', new URL(receipt.sourceURL).hostname + ', ' + new Date(receipt.observedAt).toLocaleString());
  group.append(source);
  container.append(group);
}
