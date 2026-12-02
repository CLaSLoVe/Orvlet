import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { liveSource, readSnapshot, validLiveSpec } from './live-data.mjs';

// Resolve and connect to the same address so a second DNS answer cannot route
// a public-data request into a private network. Never attach browser cookies.
const blocked = new BlockList();
for (const [address,prefix] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],
  ['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]]) blocked.addSubnet(address,prefix,'ipv4');
for (const [address,prefix] of [['2001::',32],['2001:db8::',32],['2002::',16]]) blocked.addSubnet(address,prefix,'ipv6');

export function publicAddress(address) {
  return isIP(address) === 4 ? !blocked.check(address,'ipv4') :
    isIP(address) === 6 && /^[23]/.test(address) && !blocked.check(address,'ipv6');
}

async function publicJSON(url, signal) {
  const records = await lookup(new URL(url).hostname,{all:true});
  signal.throwIfAborted();
  if (!records.length || !records.every(r => publicAddress(r.address))) throw Error('Use a data source on the public internet.');
  return new Promise((resolve,reject) => {
    const request = get(url, {agent:false, signal, headers:{Accept:'application/json','User-Agent':'Orvlet/1.0'},
      lookup:(_host,opts,done) => opts.all ? done(null,records) : done(null,records[0].address,records[0].family),
    }, res => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        reject(Error('Data source returned HTTP ' + res.statusCode + '.')); res.destroy(); return;
      }
      let size = 0;
      const chunks = [];
      res.on('error',reject);
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 1024 * 1024) { reject(Error('Data response exceeds 1 MB.')); res.destroy(); }
        else chunks.push(chunk);
      });
      res.on('end',() => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(Error('The data source did not return readable JSON.')); }
      });
    });
    request.on('error',reject);
  });
}

export async function fetchLiveData(card, signal, read = publicJSON) {
  if (!validLiveSpec(card)) throw Error('Choose a valid data source and fields.');
  const deadline = AbortSignal.timeout(20000);
  const body = await read(liveSource(card), signal ? AbortSignal.any([signal,deadline]) : deadline);
  return readSnapshot(card,body);
}
