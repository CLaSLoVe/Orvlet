const headerName=/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const reservedHeaders=new Set(['content-length','host','connection','transfer-encoding','content-type','cookie','proxy-authorization']);
const reservedParams=new Set(['model','messages','instructions','input','system','tools','tool_choice','stream','store','previous_response_id','conversation','background','__proto__','constructor','prototype']);
function object(raw,label) {
  let v;
  try { v=typeof raw==='string'?JSON.parse(raw||'{}'):raw??{}; } catch {throw Error(label+' must be a JSON object.');}
  if (!v || Array.isArray(v) || typeof v!=='object' || JSON.stringify(v).length>8000) throw Error('Invalid '+label+'.');
  return v;
}
function options(raw={}) {
  const authentication=raw.authentication||'auto', authHeader=raw.authHeader||'',authPrefix=raw.authPrefix||'';
  if(!['auto','bearer','none','custom'].includes(authentication) || (authentication==='custom'&&(!headerName.test(authHeader)||reservedHeaders.has(authHeader.toLowerCase()))) ||
    typeof authPrefix!=='string' || /[\r\n]/.test(authPrefix)) throw Error('Invalid authentication header.');
  const out={exactURL:raw.exactURL===true,authentication,authHeader,authPrefix,parameters:object(raw.parameters,'Request parameters')};
  if(Object.keys(out.parameters).some(k=>reservedParams.has(k))) throw Error('The host manages messages, tools and conversation state.');
  for(const [name,min,max,integer] of [['timeout',1,3600,false],['maxTokens',1,1000000,true],['temperature',0,2,false]]) {
    if(raw[name]===undefined || raw[name]==='') continue;
    const n=Number(raw[name]);
    if(!Number.isFinite(n)||n<min||n>max||(integer&&!Number.isInteger(n))) throw Error('Invalid '+name+'.');
    out[name]=n;
  }
  return out;
}
function headers(raw){
  const result=object(raw,'Request headers');
  for (const [name,v] of Object.entries(result)) if(!headerName.test(name)||reservedHeaders.has(name.toLowerCase())||
    typeof v!=='string'||/[\r\n]/.test(v)) throw Error('Invalid request header.');
  return result;
}
module.exports={options,headers};
