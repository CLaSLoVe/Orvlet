const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {validFilename,validWorkFile} = require('./work-file-model.mjs');

function createDocuments(profile) {
  const root=path.join(profile,'Documents');
  const attachments=new Map();
  const handles=prompt=>[...new Set(prompt.match(/\[file-[\da-f-]{36}\.(?:txt|md|csv|json)\]/gi)||[])];
  async function attach(dialog,owner) {
    const choice=await dialog.showOpenDialog(owner,{title:'Attach text files',properties:['openFile','multiSelections'],
      filters:[{name:'Text documents',extensions:['txt','md','csv','json']}]});
    if(choice.canceled) return [];
    const additions=[];
    for(const file of choice.filePaths) {
      const ext=path.extname(file).toLowerCase();
      if(!['.txt','.md','.csv','.json'].includes(ext)) throw Error('Choose a UTF-8 text, Markdown, CSV or JSON file.');
      const opened=await fs.open(file,'r');
      try {
        const data=Buffer.alloc(65537);
        const stat=await opened.stat();
        if(!stat.isFile() || stat.size>65536) throw Error('Choose a UTF-8 file of up to 64 KB.');
        let offset=0;
        while(offset<data.length) {
          const {bytesRead}=await opened.read(data,offset,data.length-offset,null);
          if(!bytesRead)break;
          offset+=bytesRead;
        }
        if(offset>65536) throw Error('Choose a UTF-8 file of up to 64 KB.');
        let text;
        try{text=new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,offset));}
        catch{throw Error('Choose a UTF-8 text file.');}
        additions.push(['[file-'+randomUUID()+ext+']',text]);
      } finally {await opened.close();}
    }
    for(const [key,text] of additions)attachments.set(key,text);
    return additions.map(([key])=>key);
  }
  function inputs(prompt) {
    return Object.fromEntries(handles(prompt).map(key=>{
      if(!attachments.has(key)) throw Error('Attach the text file again.');
      return [key,attachments.get(key)];
    }));
  }
  async function read(file) {
    if(!validWorkFile(file)) throw Error('Invalid document reference.');
    const directory=path.join(root,file.directoryID), name=path.join(directory,file.name);
    for(const item of [root,directory,name]) if((await fs.lstat(item)).isSymbolicLink()) throw Error('This document has moved.');
    if(!(await fs.stat(name)).isFile()) throw Error('This document is unavailable.');
    return fs.readFile(name,'utf8');
  }
  async function publish(spec,files,prior,signal) {
    if(!validFilename(spec.filename)) throw Error('Use a .txt, .md, .csv or .json filename.');
    let content=spec.content;
    if(typeof spec.code==='string') {
      const {runTaskCode}=require('./task-code.cjs');
      const output=await runTaskCode(spec.code,{files,previous:prior?await read(prior):''},{},{signal});
      content=output?.content;
    }
    if(typeof content!=='string' || Buffer.byteLength(content)>1024*1024) throw Error('Return a text document of up to 1 MB.');
    if(spec.filename.toLowerCase().endsWith('.json')) JSON.parse(content);
    signal.throwIfAborted();
    const ref={directoryID:randomUUID(),name:spec.filename,bytes:Buffer.byteLength(content),preview:[...content].slice(0,600).join('')};
    await fs.mkdir(root,{recursive:true,mode:0o700});
    if ((await fs.lstat(root)).isSymbolicLink()) throw Error('The document directory has moved.');
    const dir=path.join(root,ref.directoryID);
    await fs.mkdir(dir,{mode:0o700});
    try {
      await fs.writeFile(path.join(dir,ref.name),content,{flag:'wx',mode:0o600});
      if(await read(ref)!==content) throw Error('Could not verify the document.');
      signal.throwIfAborted();
      return ref;
    } catch(error) {await fs.rm(dir,{recursive:true,force:true});throw error;}
  }
  return {attach,inputs,publish,read,complete(prompt){for(const key of handles(prompt))attachments.delete(key);},
    discard(ref){if(validWorkFile(ref))return fs.rm(path.join(root,ref.directoryID),{recursive:true,force:true});}};
}
module.exports={createDocuments};
