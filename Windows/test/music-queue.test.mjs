import test from 'node:test';
import assert from 'node:assert/strict';
import {musicPlacement,insertTracks,queueAction,migrateMusicShelf} from '../music-queue.mjs';
import {createRequestRunner} from '../requests.mjs';

test('one named music player accepts future tracks, retains their order and can return to the prior track',async()=>{
  let cards=[];
  const profile={load:()=>structuredClone(cards),forDecisions:async()=>'',forRequest:async()=>({})};
  const memory={append(){},context(){},safeCardContext(t){return {title:t.title};},forgetRequest(){}};
  const runner=createRequestRunner({profile,memory,commit(task){cards=[task]}});
  const submit=prompt=>runner({prompt,requestId:crypto.randomUUID()},new AbortController().signal);
  const first=await submit('Play https://example.com/one');
  const selection=cards[0].musicSelection;
  const queued=await submit('Queue https://example.com/two');
  assert.equal(first.play,true);assert.equal(queued.play,false);assert.equal(first.taskId,queued.taskId);
  assert.equal(cards[0].url,'https://example.com/one');
  assert.equal(cards[0].musicSelection,selection);
  const immediate=insertTracks(cards[0],[{url:'https://example.com/new',title:'New song'}],'replace');
  assert.deepEqual(immediate.musicQueue.upcoming.map(t=>t.url),['https://example.com/two']);
  assert.deepEqual(immediate.musicQueue.previous.map(t=>t.url),['https://example.com/one']);
  await submit('Next track');assert.equal(cards[0].url,'https://example.com/two');
  await submit('上一首');assert.equal(cards[0].url,'https://example.com/one');
  assert.equal(cards[0].musicQueue.upcoming.length,1);
  const dup=insertTracks(cards[0],[{title:'Again',url:'https://example.com/two'}],'next');
  assert.equal(dup.musicQueue.upcoming.length,1);
  assert.equal(queueAction(cards[0],'remove',0).musicQueue.upcoming.length,0);
  assert.equal(musicPlacement('Play next Bill Evans'),'next');
});

test('upgrade joins legacy YouTube songs once and retains original card identity and conversations',()=>{
  const songs=['aaaaaaaaaaa','bbbbbbbbbbb','ccccccccccc'].map((id,i)=>({id,kind:'music',title:'Song '+i,url:'https://www.youtube.com/watch?v='+id}));
  songs[2].independentPlayer=true;
  const migrated=migrateMusicShelf({active:songs,archived:[]},10);
  assert.deepEqual(migrated.active.map(t=>t.id),[songs[0].id,songs[2].id]);
  assert.equal(migrated.archived[0].task.id,songs[1].id);
  assert.equal(migrated.active[0].musicQueue.upcoming[0].url,songs[1].url);
  assert.equal(migrateMusicShelf(migrated),migrated);
});
