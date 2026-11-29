const {test}=require('node:test'),assert=require('node:assert/strict');
test('I/O retry invokes native worker fetch with its global receiver',async()=>{
  const io=require('./static-runtime/io-resilience.js');
  const response=await io.fetchRetry('/asset',{}, {fetcher:function(){assert.equal(this,globalThis);return Promise.resolve(new Response('ok'));}});
  assert.equal(await response.text(),'ok');
});
const io=require('./static-runtime/io-resilience.js');
const response=(text,start=0,end=text.length-1,total=text.length)=>new Response(text,{status:206,headers:{'Content-Range':`bytes ${start}-${end}/${total}`}});
test('strict range recovery retries a truncated body and returns only complete validated bytes',async()=>{
  let calls=0,retries=0;const bytes=await io.exactRange('/asset',0,3,{fetcher:async()=>++calls===1?response('ab',0,3,4):response('abcd'),retryDelay:0,onRetry:()=>retries++});
  assert.equal(Buffer.from(bytes).toString(),'abcd');assert.equal(calls,2);assert.equal(retries,1);
});
test('wrong Content-Range offsets and totals never pass as valid same-length bytes',async()=>{
  for(const res of [response('abcd',4,7,8),response('abcd',0,3,9)])await assert.rejects(io.exactRange('/asset',0,3,{expectedSize:4,attempts:1,fetcher:async()=>res}),/Mismatched Content-Range/);
});
test('an ignored range response is refused instead of caching whole-file bytes at the requested offset',async()=>{
  await assert.rejects(io.exactRange('/asset',4,7,{attempts:1,fetcher:async()=>new Response('abcdefgh')}),/must support HTTP byte ranges/);
});
test('header and streamed-body stalls time out even when a fetcher ignores abort',async()=>{
  await assert.rejects(io.fetchRetry('/asset',{}, {attempts:1,timeoutMs:15,fetcher:()=>new Promise(()=>{})}),/timed out/);
  let cancelled=false;const fetcher=async()=>new Response(new ReadableStream({pull(){return new Promise(()=>{})},cancel(){cancelled=true}}),{status:206,headers:{'Content-Range':'bytes 0-3/4'}});
  await assert.rejects(io.exactRange('/asset',0,3,{attempts:1,timeoutMs:15,fetcher}),/timed out/);assert.equal(cancelled,true);
});
test('memory64 refresh uses BigInt and only falls back for a memory32 ABI TypeError',()=>{
  const seen=[],memory={buffer:new SharedArrayBuffer(8),grow:n=>{seen.push(n);if(typeof n!=='bigint')throw TypeError('memory64')}};assert.equal(io.freshMemory(memory),memory.buffer);assert.deepEqual(seen,[0n]);
  seen.length=0;memory.grow=n=>{seen.push(n);if(typeof n==='bigint')throw TypeError('memory32')};io.freshMemory(memory);assert.deepEqual(seen,[0n,0]);
  memory.grow=()=>{throw RangeError('real growth failure')};assert.throws(()=>io.freshMemory(memory),/real growth failure/);
});
test('speculative reads cannot occupy reserved demand lanes and queued hints can be promoted',async()=>{
  const scheduler=io.createScheduler(),started=[],gates=[];
  const work=id=>kind=>{started.push([id,kind]);return new Promise(resolve=>gates.push(resolve))};
  const jobs=Array.from({length:8},(_,i)=>scheduler.run('h'+i,'hint',work('h'+i)));
  await Promise.resolve();assert.equal(started.length,4);assert.equal(scheduler.snapshot().active,4);
  jobs.push(scheduler.run('d','demand',work('d')));await Promise.resolve();assert.equal(started.at(-1)[0],'d');
  scheduler.promote('h7');await Promise.resolve();assert.deepEqual(started.at(-1),['h7','demand']);assert.equal(scheduler.snapshot().active,6);
  while(gates.length){gates.splice(0).forEach(fn=>fn('ok'));await new Promise(setImmediate)}await Promise.all(jobs);assert.equal(scheduler.snapshot().active,0);
});
test('failed fetch slots are returned so later demand reads continue',async()=>{
  const scheduler=io.createScheduler({maxActive:1,maxSpeculative:1});await assert.rejects(scheduler.run('bad','hint',async()=>{throw Error('bad')}),/bad/);
  assert.equal(await scheduler.run('bad','demand',async()=>42),42);await new Promise(setImmediate);assert.equal(scheduler.snapshot().active,0);
});
