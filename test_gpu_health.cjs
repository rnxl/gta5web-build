const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const H=require('./static-runtime/gpu-health.js');
const {fixture}=require('./gpu_worker_test_fixture.cjs');
test('GPU faults invalidate frames, retain terminal loss, and recover only after a committed frame',()=>{
  let t=0;const events=[],h=H.createHealth({report:e=>events.push(e),now:()=>t});h.fault('validation','bad draw');assert.equal(h.snapshot().frameInvalid,true);h.beginFrame();assert.equal(events.length,1);h.recovered();assert.equal(events[1].kind,'frame-recovered');
  h.fault('device-lost','driver reset',{fatal:true});h.beginFrame();h.recovered();assert.equal(h.snapshot().fatal,true);assert.throws(()=>h.assertUsable(),/driver reset/);assert.equal(events.at(-1).recovery,'reload');
});
test('address-aware memory refresh uses BigInt for memory64, supports memory32 and bounds-checks before touching data',()=>{
  let current=new SharedArrayBuffer(8),calls=0;const m={get buffer(){return current},grow:n=>{assert.equal(n,0n);calls++;current=new SharedArrayBuffer(64)}};
  assert.equal(H.freshMemory(m,8).byteLength,8);assert.equal(calls,0);assert.equal(H.freshMemory(m,48).byteLength,64);assert.equal(calls,1);
  const m32={buffer:new ArrayBuffer(8),grow(n){if(typeof n==='bigint')throw TypeError();this.buffer=new ArrayBuffer(16)}};assert.equal(H.freshMemory(m32,12).byteLength,16);assert.throws(()=>H.freshMemory(m32,100),/past/);
});
test('staging pool has a global byte bound, usage isolation, expiry and double-release protection',()=>{
  let time=0;const p=H.createPool({maxBytes:16,maxAgeMs:10,now:()=>time}),a={destroyed:false,destroy(){this.destroyed=true}},b={destroy(){this.destroyed=true}},c={destroy(){this.destroyed=true}};
  p.release(a,8,1);p.release(b,8,2);assert.equal(p.release(c,8,1),false);assert.equal(c.destroyed,true);assert.equal(p.take(8,2,()=>null),b);assert.throws(()=>p.release(a,8,1),/twice/);time=11;p.prune();assert.equal(a.destroyed,true);assert.equal(p.bytes,0);
});
test('owned proxy textures and counters are destroyed once and cached views released',()=>{
  let n=0;const a={destroy:()=>n++},b={destroy:()=>n++},o={proxy_depth:{tex:a,views:new Map([['x',1]]),passes:[1]},proxy_stencil:{tex:a},proxy_fdepth:{tex:b},counter:b};assert.equal(H.destroyOwned(o),2);assert.equal(n,2);assert.equal(o.counter,null);assert.equal(o.proxy_depth,null);
});
test('partial uploads distinguish logical-end padding from live neighbouring bytes without 32-bit size wrapping',()=>{
  assert.deepEqual(H.planUpload(0,6,6),[{kind:'direct',offset:0,source:0,size:4},{kind:'padded',offset:4,source:4,size:2}]);
  assert.deepEqual(H.planUpload(2,7,16).map(p=>p.kind),['edge','direct','edge']);assert.equal(H.planUpload(2147483648,4,2147483652)[0].offset,2147483648);assert.throws(()=>H.planUpload(15,2,16));
  const [value,mask]=H.patchWords(Uint8Array.from([9,8]),0,1,2);assert.equal(value,0x00080900);assert.equal(mask,0x00ffff00);
});
test('texture descriptors fail clearly before unsupported or out-of-bounds GPU allocations',()=>{
  const d={size:{width:4,height:4,depthOrArrayLayers:1},mipLevelCount:1,sampleCount:1,dimension:'2d',format:'bc1-rgba-unorm'},l={maxTextureDimension2D:8,maxTextureArrayLayers:2};assert.throws(()=>H.validateTexture(d,l,new Set()),/BC texture compression/);assert.equal(H.validateTexture(d,l,new Set(['texture-compression-bc'])),d);assert.throws(()=>H.validateTexture({...d,size:{...d.size,width:16}},l,new Set(['texture-compression-bc'])),/exceeds/);
});
const installed=fs.existsSync('standalone/b/d045dd0637/wgpu_worker.js');
test('adapted worker destroys retired queries and late completions cannot overwrite a reused native slot',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});e.api.createQuery(1,1,512);e.api.endQuery(1,7);const q=e.api.queries.get(1);await e.api.destroy(1);assert.equal(e.api.queries.size,0);e.api.memoryBytes().fill(77,512,528);e.api.queryStore(q,99,7);assert.deepEqual([...e.api.memoryBytes().slice(512,528)],Array(16).fill(77));
});

test('adapted worker ignores older occlusion readbacks that complete after the current issue',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});e.api.createQuery(1,1,512);const q=e.api.queries.get(1),words=new Int32Array(e.api.memoryBytes().buffer);
  function readback(seq,value){
    let finish;const ready=new Promise(resolve=>finish=resolve),data=new BigUint64Array(32);data[0]=value;
    const res={layout:[{q,seq,slots:[0]},0,true],size:256,RU:132,MU:264,
      map:{mapAsync:()=>ready,getMappedRange:()=>data.buffer,unmap(){},destroy(){}},rb:{destroy(){}}};
    e.api.mapResolves(res);return finish;
  }
  e.api.endQuery(1,1);const finishOld=readback(1,0n);
  e.api.endQuery(1,2);const finishCurrent=readback(2,1n);
  finishCurrent();await new Promise(setImmediate);assert.equal(words[128],2);assert.equal(words[130],65536);
  const completed=[...words.slice(128,132)];finishOld();await new Promise(setImmediate);
  assert.deepEqual([...words.slice(128,132)],completed);assert.equal(e.api.health.snapshot().fatal,false);
});

test('adapted worker query completion uses 32-bit sequence equality across signed boundaries and wrap',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});e.api.createQuery(1,1,512);const q=e.api.queries.get(1),words=new Int32Array(e.api.memoryBytes().buffer);
  for(const [i,seq] of [0x7fffffff,0x80000000,0xffffffff,0].entries()){
    e.api.endQuery(1,seq);e.api.queryStore(q,BigInt(100+i),seq);
    assert.equal(words[128]>>>0,seq);assert.equal(words[130],100+i);assert.equal(words[131],0);
  }
  const completed=[...words.slice(128,132)];e.api.queryStore(q,0n,0xffffffff);e.api.queryStore(q,0n,1);
  assert.deepEqual([...words.slice(128,132)],completed);
});
test('adapted worker converts real device-loss event to a terminal explicit fault',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});e.lost({reason:'unknown',message:'driver reset'});await new Promise(setImmediate);assert.equal(e.api.health.snapshot().fatal,true);assert.ok(e.sent.some(x=>x.name==='game-health-fixture'&&x.message.kind==='device-lost'));
});
test('adapted worker identifies WebIDL GPUOutOfMemoryError by interface constructor without Error.name',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});e.listeners.uncapturederror({error:{constructor:{name:'GPUOutOfMemoryError'},message:'GPU allocation failed'}});assert.equal(e.api.health.snapshot().fatal,true);assert.equal(e.api.health.snapshot().lastFault.kind,'gpu-oom');
});
test('adapted worker releases native event queries after queue rejection instead of leaving an infinite wait',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});e.api.createQuery(1,0,512);e.failQueue();e.api.endQuery(1,9);e.api.onSubmitted();await new Promise(setImmediate);const v=new Int32Array(e.api.memoryBytes().buffer);assert.equal(v[128],9);assert.equal(e.api.health.snapshot().fatal,true);
});
test('adapted worker releases occlusion waits and destroys readback buffers when mapping fails',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});e.api.createQuery(1,1,512);e.api.endQuery(1,17);let destroyed=0;
  e.api.mapResolves({layout:[{q:e.api.queries.get(1),seq:17,slots:[0]},0,true],map:{mapAsync:()=>Promise.reject(Error('mapping lost')),destroy:()=>destroyed++},rb:{destroy:()=>destroyed++}});
  await new Promise(setImmediate);const v=new Int32Array(e.api.memoryBytes().buffer);assert.equal(v[128],17);assert.equal(v[130],65536);assert.equal(destroyed,2);assert.equal(e.api.health.snapshot().fatal,true);
});
test('adapted worker signals native fence even when queue completion rejects',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});e.failQueue();await e.api.fence(512,27);assert.equal(new Int32Array(e.api.memoryBytes().buffer)[128],27);assert.equal(e.api.health.snapshot().lastFault.kind,'fence-completion');
});
test('adapted worker diagnostics acknowledge real validation, invalid-frame and device-loss injections',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});const channel=e.channels.get('game-diagnostics-fixture');
  channel.onmessage({data:{command:'simulate-gpu-validation'}});assert.equal(e.api.health.snapshot().frameInvalid,true);assert.equal(e.api.health.snapshot().fatal,false);
  e.api.health.beginFrame();e.api.health.recovered();channel.onmessage({data:{command:'invalidate-next-frame'}});assert.equal(e.api.health.snapshot().lastFault.kind,'diagnostic-frame');
  channel.onmessage({data:{command:'simulate-device-loss'}});await new Promise(setImmediate);assert.equal(e.api.health.snapshot().fatal,true);assert.equal(e.sent.filter(x=>x.message.kind==='diagnostic-ack').length,3);
});
test('adapted worker holds rendering after an external terminal asset failure without a channel loop',{skip:!installed},async()=>{
  const e=fixture();e.channels.get('game-health-fixture').onmessage({data:{source:'io',kind:'asset-read-failed',fatal:true,message:'Missing streamed asset'}});assert.equal(e.api.health.snapshot().fatal,true);assert.equal(e.api.health.snapshot().lastFault.kind,'upstream-io');
  const count=e.sent.length;e.channels.get('game-health-fixture').onmessage({data:e.sent.at(-1).message});assert.equal(e.sent.length,count);
});
test('adapted worker occlusion-budget exhaustion fails open to visible geometry',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});e.api.createQuery(1,1,512);e.api.occlusion.next=e.api.occlusion.capacity;e.api.setPass({endOcclusionQuery(){},end(){}});e.api.beginQuery(1);e.api.endQuery(1,9);e.api.recordResolves();const v=new Int32Array(e.api.memoryBytes().buffer);assert.equal(v[128],9);assert.equal(v[130],65536);assert.equal(e.api.health.snapshot().fatal,false);
});
test('adapted worker preserves adjacent GPU bytes during unaligned partial uploads',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});e.api.createBuffer(1,16,1,0,4);const b=e.api.objects.get(1).gpu;b.data.set(Array.from({length:16},(_,i)=>i));e.api.memoryBytes().set([90,91,92,93,94],512);e.api.uploadBuffer(1,2,5,512,false);e.api.flush();assert.deepEqual([...b.data],[0,1,90,91,92,93,94,7,8,9,10,11,12,13,14,15]);assert.ok(e.buffers.filter(x=>x.size===12).every(x=>x.destroyed));
});
test('adapted worker copies every byte of partial GPU regions without truncating tails',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});e.api.createBuffer(1,32,1,0,4);e.api.createBuffer(2,32,1,0,4);const a=e.api.objects.get(1).gpu,b=e.api.objects.get(2).gpu;a.data.set(Array.from({length:32},(_,i)=>i));b.data.fill(77);e.api.copyRegion(2,0,3,0,0,1,0,1,2,0,0,11,0,0);e.api.flush();assert.deepEqual([...b.data.slice(0,14)],[77,77,77,2,3,4,5,6,7,8,9,10,77,77]);
});
test('adapted worker copies overlapping GPU ranges in the safe direction across chunk boundaries',{skip:!installed},async()=>{
  const e=fixture();await e.api.initDevice({});const size=1048608;e.api.createBuffer(1,size,1,0,4);const object=e.api.objects.get(1),bytes=object.gpu.data;for(let i=0;i<size;i++)bytes[i]=i%251;const before=bytes.slice(),n=1048591;e.api.copyBufferBytes(object,0,object,1,n);e.api.flush();assert.deepEqual(bytes.slice(1,n+1),before.slice(0,n));
});
