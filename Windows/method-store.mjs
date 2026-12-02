import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {normalizeSpec} from './core.mjs';
import {safeForMemory,safeLocalText} from './memory.mjs';
import {readFields} from './workspace.mjs';
import {browserURL,browserStartURL,browserInstruction,hasBrowserAddress} from './browser-card.mjs';

const normalized = value => value.normalize('NFC').trim().replace(/\s+/gu,' ');
const digest = value => createHash('sha256').update(value).digest('hex');
const numbers = /(?<![a-z\d_.])[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?![\d_.])/giu;

function controls(spec) {
  return spec.kind==='calculator'
    ? spec.inputs.map(i=>({key:i.id,label:i.label,type:'number',unit:i.unit}))
    : spec.fields.map(({key,label,type,options,min,max})=>({key,label,type,options,min,max}));
}

function fieldValues(spec) {
  return spec.kind==='calculator' ? Object.fromEntries(spec.inputs.map(i=>[i.id,i.value])) : readFields(spec,spec.state);
}

function bind(spec,values) {
  if (spec.kind==='calculator') {
    for(const field of spec.inputs) {
      if (Object.hasOwn(values,field.id)) field.value=values[field.id];
    }
  } else Object.assign(spec.state,readFields(spec,values));
  return normalizeSpec(spec);
}

function repeatSignature(request) {
  const values=[];
  const shape=request.replace(numbers,token=>{values.push(Number(token));return '\x00';});
  return {pattern:digest(shape),values};
}

function numericBindings(spec,values) {
  if (spec.kind!=='calculator' || !values.length || new Set(values).size!==values.length ||
      spec.results.some(r=>r.tokens.some(t=>values.includes(t)))) return null;
  const fields=fieldValues(spec);
  const numeric=controls(spec).filter(f=>['number','range'].includes(f.type));
  const keys=values.map(n=>numeric.filter(f=>fields[f.key]===n).map(f=>f.key));
  return keys.every(matches=>matches.length===1) ? keys.map(matches=>matches[0]) : null;
}

export function openMethodStore(folder,language=()=>'English') {
  const file=path.join(folder,'saved-interfaces.json');
  let entries=[],rules=[],web=[];
  try {
    const data=JSON.parse(fs.readFileSync(file,'utf8'));
    if(Array.isArray(data)) entries=data;
    else ({entries,rules,web}=data);
  }
  catch(error){if(error.code!=='ENOENT') throw Error('Could not read saved interfaces.');}
  if (![entries,rules,web].every(Array.isArray)) throw Error('Could not read saved interfaces.');
  let revision=0;
  const current=()=>entries.filter(e=>e.language===language());
  const ruleVersion=()=>rules.length?digest(JSON.stringify(rules)):undefined;
  function replace(next,nextRules=rules,nextWeb=web) {
    const temporary=file+'.'+randomUUID()+'.tmp';
    try {
      fs.writeFileSync(temporary,JSON.stringify({entries:next,rules:nextRules,web:nextWeb}),{flag:'wx',mode:0o600});
      fs.renameSync(temporary,file);
      entries=next;rules=nextRules;web=nextWeb;
    } finally {fs.rmSync(temporary,{force:true});}
  }
  return {
    revision:()=>revision,
    count:()=>entries.length+rules.length+web.length,
    clear() {replace([],[],[]);revision++;},
    rules:()=>structuredClone(rules),
    saveRule({subject,instruction}) {
      if(!safeForMemory(subject)||!safeForMemory(instruction)||subject.length>120||instruction.length>500)
        throw Error('Use a short card category and presentation preference without private details.');
      const next=[...rules.filter(r=>r.subject.toLowerCase()!==subject.toLowerCase()),{subject,instruction}].slice(-32);
      if(JSON.stringify(next)!==JSON.stringify(rules)){replace(entries,next);revision++;}
    },
    rememberWeb(prompt,title,receipt,version) {
      if(version!==revision || !receipt?.layout?.fields?.length || !safeLocalText(title))return;
      const url=new URL(receipt.sourceURL);
      const abstract=browserInstruction(prompt,'')?.trim();
      if(!abstract || !safeForMemory(abstract))return;
      const {fields,actions}=receipt.layout;
      if([...fields,...actions].some(s=>s.label && !safeForMemory(s.label)))return;
      const exact=digest(normalized(prompt));
      const recipe={exact,title,language:language(),style:ruleVersion(),fields:structuredClone(fields),actions:structuredClone(actions),readOnly:receipt.layout.readOnly};
      if(receipt.layout.markup)recipe.markup=structuredClone(receipt.layout.markup);
      if(!url.search&&!url.hash)recipe.url=url.href;
      replace(entries,rules,[recipe,...web.filter(e=>e.exact!==exact||e.language!==language())].slice(0,16));
    },
    matchWeb(prompt) {
      const rows=web.filter(e=>e.language===language());
      const exact=rows.find(e=>e.style===ruleVersion() && e.readOnly && e.exact===digest(normalized(prompt)));
      const explicit=hasBrowserAddress(prompt);
      const name=browserInstruction(prompt,'')?.trim().replace(/(?:\s+on|\s+at|\s+for|\s*在)\s*$/iu,'').replace(/[.!。！]$/u,'')
        .match(/^(?:reuse |use (?:the )?saved |复用|重用)\s*(.+)$/iu)?.[1].trim();
      const named=rows.filter(e=>name && e.title.toLowerCase()===name.toLowerCase());
      const recipe=exact || (named.length===1 && named[0]);
      const url=recipe && (explicit ? browserStartURL(prompt) : recipe.url);
      if(!browserURL(url))return;
      return {kind:'browser',title:recipe.title,url,layout:{fields:structuredClone(recipe.fields),actions:structuredClone(recipe.actions),
        ...(recipe.markup?{markup:structuredClone(recipe.markup)}:{})}};
    },
    remember(prompt,spec,startRevision,startLanguage=language()) {
      if (!['workspace','calculator'].includes(spec.kind) || startRevision!==revision ||
          !safeForMemory(prompt) || !safeForMemory(spec.title)) return;
      const design=normalizeSpec(spec);
      // Only the original design can enter the library. Exclude sensitive field
      // defaults and private text in generated scripts, labels and data.
      const strings=value=>value===null?[]:typeof value==='string'?[value]:typeof value==='object'?Object.values(value).flatMap(strings):[];
      if(strings(design).some(s=>s.trim() && !safeLocalText(s))) return;
      if(strings([design.title,controls(design),design.results?.map(r=>r.label),design.outputs?.map(o=>o.label),design.actions?.map(a=>a.label)])
          .some(s=>s.trim() && !safeForMemory(s))) return;
      const request=normalized(prompt);
      const exact=digest(request);
      const {pattern,values}=repeatSignature(request);
      const keys=numericBindings(design,values);
      const previous=entries.find(e=>e.language===startLanguage && e.exact===exact);
      const entry={id:previous?.id||randomUUID(),language:startLanguage,style:ruleVersion(),exact,spec:design,...(keys?{pattern,keys}:{})};
      replace([entry,...entries.filter(e=>e.id!==entry.id)].slice(0,16));
    },
    language,
    match(prompt) {
      if(!safeForMemory(prompt)) return;
      const request=normalized(prompt), rows=current().filter(e=>e.style===ruleVersion());
      const exact=rows.find(e=>e.exact===digest(request));
      if(exact) return structuredClone(exact.spec);
      const {pattern,values}=repeatSignature(request);
      const options=rows.filter(e=>e.pattern===pattern && e.keys.length===values.length);
      if(options.length===1) {
        const match=options[0];
        try {return bind(structuredClone(match.spec),Object.fromEntries(match.keys.map((k,i)=>[k,values[i]])));}
        catch{return;}
      }
      const label=/^(?:reuse |use (?:the )?saved |(?:make|create|add) another |复用|再建一个|再做一个)(.+?)[.!。！]?$/iu.exec(request)?.[1]?.trim().toLowerCase();
      const names=label && rows.filter(e=>normalized(e.spec.title).toLowerCase()===label);
      if(names?.length===1) return structuredClone(names[0].spec);
    },
    catalogue() {
      return current().slice(0,8).map(({id,spec})=>({id,title:spec.title,fields:controls(spec),
        outputs:(spec.results||spec.outputs).map(o=>o.label),actions:spec.actions?.map(a=>a.label)}));
    },
    instantiate(id,values) {
      const spec=current().find(e=>e.id===id)?.spec;
      if(!spec || !values || typeof values!=='object' || Array.isArray(values)) throw Error('Choose a saved interface and supply its inputs.');
      const fields=controls(spec);
      if(Object.keys(values).length!==fields.length || !fields.every(f=>Object.hasOwn(values,f.key) && values[f.key]!=null))
        throw Error('Supply fresh values for every saved input.');
      return bind(structuredClone(spec),values);
    },
  };
}
