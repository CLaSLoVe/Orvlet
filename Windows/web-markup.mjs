// The model supplies a small HTML fragment. Only this plain element tree and
// validated declarations reach the renderer, never executable HTML or raw CSS.
const tags=new Set('div span p strong em small section header footer h1 h2 h3 button ul ol li br hr table caption thead tbody tr th td figure figcaption dl dt dd time'.split(' '));
const selector=/^(?:(?:[a-z][a-z0-9]*|\.[A-Za-z][\w-]{0,39})(?:\.[A-Za-z][\w-]{0,39})*)(?:\s+(?:[a-z][a-z0-9]*|\.[A-Za-z][\w-]{0,39})){0,3}$/u;
const palette=/^(?:currentColor|inherit|transparent|var\(--(?:ink|muted|accent|tint|soft|line|pearl|sheet)\))$/iu;
const flow={display:['block','inline','inline-block','flex','inline-flex','grid','table'],'flex-direction':['column','row'],
  'flex-wrap':['wrap','nowrap'],'align-items':['start','end','center','stretch','baseline','flex-start','flex-end'],
  'justify-content':['start','end','center','space-between','flex-start','flex-end'],'text-align':['left','right','center','start','end'],
  'font-weight':['normal','medium','bold','400','500','600','700'],'font-variant-numeric':['normal','tabular-nums']};
function allowedDeclaration(name,value) {
  if(Object.hasOwn(flow,name) && flow[name].includes(value))return true;
  if(['color','background-color','border-color'].includes(name))return palette.test(value);
  if(name==='font-size')return /^(?:1[0-9]|2[0-9]|3[0-6])px$/u.test(value);
  if(name==='line-height')return /^(?:1(?:\.[0-9]{1,2})?|2)$/u.test(value);
  if(name==='grid-template-columns')return /^(?:(?:auto|[1-4]fr)(?: (?:auto|[1-4]fr)){0,3}|repeat\([1-4],\s*1fr\))$/u.test(value);
  if(['gap','row-gap','column-gap','padding','margin','border-radius'].includes(name))
    return value.split(/\s+/u).length<=4 && value.split(/\s+/u).every(v=>/^(?:0|(?:[0-9]|[12][0-9]|3[0-2])px)$/u.test(v));
  if(name==='border')return /^1px solid var\(--(?:line|soft)\)$/u.test(value);
  return false;
}
function cssRules(css) {
  if(typeof css!=='string'||css.length>4000)return [];
  const result=[];
  const rules=/([^{}]+)\{([^{}]*)\}/gy;
  let i=0;
  while(i<css.length && css.slice(i).trim()) {
    const rule=rules.exec(css);
    if(!rule || result.length>=32)return [];
    i=rules.lastIndex;
    const selectors=rule[1].trim().split(',').map(s=>s.trim());
    if(!selectors.every(s=>selector.test(s)))continue;
    const declarations=[];
    for(const part of rule[2].split(';')) {
      const match=/^\s*([a-z-]+)\s*:\s*([^:;]+?)\s*$/u.exec(part);
      if(match && allowedDeclaration(match[1],match[2]))declarations.push(match[1]+':'+match[2]);
    }
    if(declarations.length)result.push(selectors.join(',')+'{'+declarations.join(';')+'}');
  }
  return result;
}

const safeKey=/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/u;
export function compileWebMarkup(markup,fields,actions) {
  if(typeof markup?.html!=='string'||markup.html.length>7000)return null;
  const root={children:[]},stack=[root],seen=new Set(),used=new Set();
  const fieldKeys=new Set(['title',...fields.flatMap((_,i)=>['reading'+(i+1),'label'+(i+1)])]);
  const buttons=new Set(actions.map((a,i)=>a.key||'action'+(i+1)));
  const literals=new Set([...fields.map(s=>s.label),...actions.map(s=>s.label)].filter(Boolean));
  const source=markup.html.trim(),tokens=/<\/([a-z0-9]+)\s*>|<([a-z0-9]+)((?:\s+[a-z-]+\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))*)\s*(\/?)>|([^<>]+)/gy;
  let i=0,count=0;
  while(i<source.length) {
    const token=tokens.exec(source);
    if(!token||++count>180||stack.length>14)return null;
    i=tokens.lastIndex;
    const parent=stack.at(-1);
    if(token[1]) {
      if(parent.tag!==token[1])return null;
      stack.pop();continue;
    }
    if(token[5]) {
      const value=token[5].trim();
      if(!value)continue;
      if(parent.action)continue;
      if(!literals.has(value)||parent.bind)return null;
      parent.children.push(value);continue;
    }
    const tag=token[2];
    if(!tags.has(tag)||parent.bind||parent.action)return null;
    const el={tag,children:[]};
    for(const a of token[3].matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
      const value=a[2]??a[3];
      if(a[1]==='class' && /^[a-zA-Z][\w-]{0,39}(?: [a-zA-Z][\w-]{0,39}){0,3}$/u.test(value))el.className=value;
      else if(a[1]==='data-bind' && fieldKeys.has(value) && tag!=='button'){el.bind=value;seen.add(value);}
      else if(a[1]==='data-action' && tag==='button' && safeKey.test(value))el.action=value;
      else return null;
    }
    if(tag==='button' && !el.action)return null;
    // A site can remove or rename a previously verified action between visits.
    // Keep the surrounding design but omit that control from the new page.
    if(!el.action||buttons.has(el.action)) {
      if(el.action && used.has(el.action))return null;
      if(el.action)used.add(el.action);
      parent.children.push(el);
    }
    if(!token[4] && !['br','hr'].includes(tag))stack.push(el);
  }
  if(stack.length!==1||fields.some((_,i)=>!seen.has('reading'+(i+1))))return null;
  return {tree:root.children,rules:cssRules(markup.css||''),used};
}
