import test from 'node:test';
import assert from 'node:assert/strict';
import {createTask, parseRequest, normalizeSpec, validateTask, nextClockEnd, timerChange, taskValue} from '../core.mjs';
import {fetchLiveData, publicAddress} from '../public-data.mjs';
import {publicURL, readSnapshot} from '../live-data.mjs';
import {reminderChange} from '../card-reminders.mjs';

test('weather request uses the selected named city, forecast day, units and observed provider date',async()=>{
  const spec=normalizeSpec(parseRequest('明天香港天气'));
  assert.equal(spec.city,'香港');
  assert.equal(spec.day,1);
  assert.deepEqual(parseRequest('Weather in Tokyo tomorrow in Fahrenheit'),{kind:'weather',city:'Tokyo',day:1,unit:'F'});
  assert.equal(parseRequest('东京时钟，用12小时制').hourStyle,'12h');
  const body={weather:[{}, {date:'2026-12-02',maxtempC:'25',mintempC:'15'}]};
  spec.snapshot=await fetchLiveData(spec,undefined,async(url)=>{
    assert.equal(url,'https://wttr.in/%E9%A6%99%E6%B8%AF?format=j1'); return body;
  });
  const saved=createTask(spec,'明天香港天气');
  assert.equal(taskValue(saved),'25 °C');
  assert.equal(saved.snapshot.readings[0].raw,25);
  assert.equal(saved.snapshot.date,'2026-12-02');
  assert.equal(validateTask({...saved,city:'London'}),false);
  assert.throws(()=>readSnapshot({...spec,unit:'F'},body),/temperature/);
});

test('public data reads bounded scalar JSON pointers, preserving zero and false; credentials and private hosts are rejected',()=>{
  for(const raw of ['http://example.org/a','https://127.0.0.1/','https://foo.internal/','https://' + 'p:a@host.example/','https://data.example/?api_key=s']) {
    assert.throws(()=>publicURL(raw));
  }
  for(const ip of ['127.0.0.1','10.1.0.2','::1','::ffff:127.0.0.1','169.254.169.254','2002:7f00::1']) assert.equal(publicAddress(ip),false,ip);
  assert.equal(publicAddress('1.1.1.1'),true);
  const card=normalizeSpec({kind:'data',title:'Tide',url:'https://data.example.org/water',
    refreshSeconds:60,fields:[{label:'Level',pointer:'/sea~1level',unit:'m'},{label:'Flooding',pointer:'/has~0flood'}]});
  card.snapshot=readSnapshot(card,{'sea/level':0,'has~flood':false});
  assert.equal(taskValue(createTask(card,'Read tide level')),'0 m');
  assert.throws(()=>readSnapshot(card,{'has~flood':true}),/Level/);
  assert.throws(()=>normalizeSpec({...card,refreshSeconds:2}));
});

test('alarms trigger on transitions and clear only while-condition alarms on crossing back',()=>{
  const rule={label:'Level',condition:'atLeast',value:3,message:'High water',delivery:'whileCondition'};
  assert.equal(reminderChange(rule,undefined,4),undefined);
  assert.equal(reminderChange(rule,2,3),'deliver');
  assert.equal(reminderChange(rule,3,4),undefined);
  assert.equal(reminderChange(rule,3,1),'withdraw');
  assert.equal(reminderChange({...rule,delivery:'untilAcknowledged'},3,1),undefined);
});

test('timer end times roll to the next local day; extending, stopping and restarting retain timed history',()=>{
  const now=new Date(2026,11,1,23,45).getTime();
  assert.equal(nextClockEnd('00:15',now),now+1800000);
  assert.ok(Number.isNaN(nextClockEnd('25:00',now)));
  const task=createTask({kind:'timer',title:'Tea',durationMs:120000},'Tea',[],now);
  const ext=timerChange(task,'addMinute',now+90000);
  assert.equal(ext.deadline,now+180000);
  const done=timerChange(ext,'finish',now+180000);
  assert.equal(done.timerNotice,true);
  const restarted=timerChange(done,'restart',now+200000);
  assert.equal(restarted.timerNotice,false);
  assert.equal(taskValue(restarted,now+200000),'3:00');
  const stopped=timerChange(restarted,'stop',now+201000);
  assert.deepEqual(stopped.timerHistory.map(e=>e.state),['Time is up','Stopped']);
  assert.equal(validateTask(JSON.parse(JSON.stringify(stopped))),true);
});
