const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function client(tick){
  let time=0;const memory={buffer:new SharedArrayBuffer(65536)},words=new Int32Array(memory.buffer,1024,64);
  const window={dispatchEvent:()=>{}},document={body:{dataset:{}}};
  vm.runInNewContext(fs.readFileSync('static-runtime/native-client.js','utf8'),{
    window,document,CustomEvent:class{},Int32Array,Atomics,performance:{now:()=>time},
    setTimeout:resolve=>queueMicrotask(()=>{time+=40;tick?.(words,memory);resolve()})
  });
  return {api:window.StandaloneNative,words,attach:()=>window.StandaloneNative.attach({memory,block:1024,version:1})};
}
test('client waits for a real bridge and reads acknowledged results',async()=>{
  const c=client(w=>{w[5]=123;Atomics.store(w,0,3)});
  await assert.rejects(c.api.run(1),/still loading/);c.attach();assert.equal(await c.api.run(2,42),123);assert.equal(c.words[0],0);assert.equal(c.words[2],42);
});

test('position readback waits for native acknowledgement and reads the isolated double-precision coordinates',async()=>{
  const c=client((w,memory)=>{assert.equal(w[1],13);const v=new DataView(memory.buffer);[10.5,-200.25,31].forEach((n,i)=>v.setFloat64(2048+i*8,n,true));w[48]=7;w[49]=42;w[5]=42;Atomics.store(w,0,3)});
  c.attach();const p=await c.api.position();assert.equal(p.sequence,7);assert.equal(p.ped,42);assert.deepEqual([...p.position],[10.5,-200.25,31]);
});
test('client rejects overlapping requests and preserves the first request arguments',async()=>{
  const c=client(w=>{w[5]=9;Atomics.store(w,0,3)});c.attach();const first=c.api.run(2,42);await assert.rejects(c.api.run(4,17),/still running/);assert.equal(await first,9);assert.equal(c.words[2],42);
});
test('an engine failure never becomes a successful UI result',async()=>{
  let c;c=client(w=>{c.api.error('model unavailable');Atomics.store(w,0,-1)});c.attach();await assert.rejects(c.api.run(2),/model unavailable/);assert.equal(c.words[0],0);
});
test('a timed-out busy engine cannot have its mailbox overwritten',async()=>{
  const c=client(w=>Atomics.store(w,0,2));c.attach();await assert.rejects(c.api.run(2),/No response/);assert.equal(c.words[0],2);await assert.rejects(c.api.run(4),/still running/);assert.equal(c.words[1],2);
});
test('a timed-out unclaimed request is cancelled and the queue becomes reusable',async()=>{
  const c=client();c.attach();await assert.rejects(c.api.run(2),/No response/);assert.equal(c.words[0],0);
});
