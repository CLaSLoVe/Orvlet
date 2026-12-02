import {node,button} from './elements.mjs';
function output(o,value) {
  const group=node('div','fields');
  group.append(node('strong','result-label',o.label));
  if (o.type==='list' && Array.isArray(value)) {
    const list=node('ul',''); for (const v of value.slice(0,100)) list.append(node('li','',String(v)));
    group.append(list);
  } else if (o.type==='table' && Array.isArray(value)) {
    const table=node('table',''); for(const row of value.slice(0,100)) {
      const tr=table.insertRow();
      for(const cell of (Array.isArray(row)?row:[row]).slice(0,16)) tr.insertCell().textContent=String(cell??'');
    }group.append(table);
  } else if (['line','bars'].includes(o.type) && Array.isArray(value)) {
    const items=value.filter(p=>p && Number.isFinite(p.value)).slice(0,96);
    const lo=Math.min(0,...items.map(p=>p.value)), hi=Math.max(0,...items.map(p=>p.value));
    if (items.length) {
      const canvas=node('canvas','');canvas.width=520;canvas.height=148;canvas.style.width='100%';
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=ctx.strokeStyle=getComputedStyle(document.documentElement).color;
      const point=n=>136-124*(n-lo)/(hi-lo||1), dx=500/items.length;
      items.forEach((p,i)=>{const x=10+i*dx;
        if(o.type==='bars') ctx.fillRect(x,point(p.value),dx*0.7,point(0)-point(p.value));
        else if(i===0){ctx.beginPath();ctx.moveTo(x,point(p.value));}else ctx.lineTo(x,point(p.value));});
      if(o.type==='line') ctx.stroke();
      canvas.setAttribute('role','img');canvas.setAttribute('aria-label',items.map(p=>p.label+' '+p.value).join(', '));
      group.append(canvas,node('span','explanation',String(items[0].label)+' – '+String(items.at(-1).label)));
    }
  } else group.append(node('output','',String(value??'')));
  return group;
}
export function renderWorkspace(container,task,api,onChange,showError) {
  const controls=new Map(),results=node('div','fields'),buttons=node('div','actions');
  let current=task,queue=Promise.resolve();
  const fieldValue=el=>el.type==='checkbox'?el.checked:
    ['range','number'].includes(el.type)?el.valueAsNumber:el.value;
  function sync(card,submitted) {
    current=card;
    for (const [key,el] of controls) {
      if (!submitted || !Object.is(fieldValue(el),submitted[key])) continue;
      if (el.type==='checkbox') el.checked=Boolean(card.state[key]);
      else el.value=card.state[key]??'';
    }
    results.replaceChildren(...card.outputs.map(o=>output(o,card.state[o.key])));
  }
  function apply(action) {
    const input=Object.fromEntries([...controls].map(([key,el])=>[key,fieldValue(el)]));
    queue=queue.then(async()=>{
      const updated=await api.workspaceAction({id:current.id,action,input});
      sync(updated,input);onChange(updated);
    }).catch(showError);
  }
  for(const f of task.fields){
    const row=node('label','',f.label),el=node(f.type==='select'?'select':'input','');
    if (f.type==='select') el.replaceChildren(...f.options.map(s=>new Option(s,s)));
    else el.type=f.type;
    if(f.type==='range'){el.min=f.min;el.max=f.max;}
    if(f.type==='checkbox'){row.className='check';el.checked=Boolean(task.state[f.key]);}else el.value=task.state[f.key]??'';
    el.addEventListener('change',()=>apply(''));
    controls.set(f.key,el);row.append(el);container.append(row);
  }
  for(const a of task.actions) buttons.append(button(a.label,'secondary',()=>apply(a.key)));
  container.append(buttons,results);sync(task);
}
