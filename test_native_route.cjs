/* Real client/worker queue code with instrumented native-call witnesses.
 * These VM checks verify ABI dispatch and mailbox isolation, not GTA pathfinding.
 */
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function fixture({diagnostics=true}={}){
  let now=100,vehicle=101,ped=42,active=1n;
  const memory={buffer:new SharedArrayBuffer(65536)},block=1024,view=new DataView(memory.buffer),calls=[],messages=[];
  const window={location:{search:diagnostics?'?mode=sandbox&diagnostics=1':'?mode=sandbox'},dispatchEvent(){}},document={body:{dataset:{}}};
  let imports;
  vm.runInNewContext(fs.readFileSync('static-runtime/native-client.js','utf8'),{window,document,URLSearchParams,CustomEvent:class{},Int32Array,Atomics,DataView,performance:{now:()=>now},
    setTimeout:resolve=>queueMicrotask(()=>{now+=40;imports.emscripten_get_now();resolve()})});
  const client=window.StandaloneNative;
  const ex={__trainer_hook_flag:{value:1},trainer_alloc:()=>BigInt(block),trainer_active_script:()=>active,trainer_player_ped:()=>ped,
    trainer_vehicle_ped_is_in:(handle,last)=>{calls.push({kind:'vehicle',args:[handle,last]});return vehicle},
    trainer_drive_long_range:(...args)=>calls.push({kind:'drive',args,target:[0,8,16].map(n=>view.getFloat32(Number(args[2])+n,true))}),
    trainer_clear_ped_tasks:(...args)=>calls.push({kind:'stop',args}),trainer_set_heading:(...args)=>calls.push({kind:'heading',args}),
    trainer_coords:p=>[10,20,30].forEach((value,i)=>view.setFloat32(Number(p)+8*i,value,true))};
  const context={performance:{now:()=>now},postMessage(message){messages.push(message);if(message.nativeBridge)client.attach(message.nativeBridge);if(message.nativeError)client.error(message.nativeError)},Int32Array,DataView,Atomics};
  vm.runInNewContext(fs.readFileSync('static-runtime/native-worker.js','utf8'),context);
  imports={emscripten_get_now:()=>now};context.StandaloneNativeWorker.wrap(imports,()=>ex);context.StandaloneNativeWorker.initialize(ex,memory);
  const words=new Int32Array(memory.buffer,block,64);
  return {client,memory,view,block,words,calls,messages,ex,setVehicle:value=>vehicle=value,setPed:value=>ped=value,setActive:value=>active=value};
}

test('client→shared mailbox→engine hook dispatches the guarded AI native with padded f32 target and bounded defaults',async()=>{
  const e=fixture();await e.client.position();
  const telemetry=new Uint8Array(e.memory.buffer,e.block+1024,24).slice();
  e.view.setFloat64(e.block+768,12345,true);
  assert.equal(await e.client.driveTo([10.5,-200.25,31.75]),101);
  const call=e.calls.find(x=>x.kind==='drive');
  assert.deepEqual(call.target,[10.5,-200.25,31.75]);
  assert.deepEqual(call.args,[42,101,BigInt(e.block+1216),14,786603,20]);
  assert.deepEqual(new Uint8Array(e.memory.buffer,e.block+1024,24),telemetry);
  assert.equal(e.view.getFloat64(e.block+768,true),12345);assert.equal(e.words[0],0);
  assert.deepEqual(e.calls.find(x=>x.kind==='vehicle').args,[42,0]);
});

test('stop route calls normal ClearPedTasks and heading applies to current vehicle with finite normalization',async()=>{
  const e=fixture();assert.equal(await e.client.stopRoute(),42);assert.deepEqual(e.calls.find(x=>x.kind==='stop').args,[42]);
  assert.equal(await e.client.setHeading(480),101);assert.deepEqual(e.calls.find(x=>x.kind==='heading').args,[101,120]);
  e.setVehicle(0);assert.equal(await e.client.setHeading(-90),42);assert.deepEqual(e.calls.at(-1).args,[42,270]);
});

test('route APIs require opt-in diagnostics and never schedule movement automatically',async()=>{
  for(const diagnostics of [false,true]){
    const e=fixture({diagnostics});assert.equal(e.calls.length,0);
    if(!diagnostics){await assert.rejects(e.client.driveTo([1,2,3]),/diagnostics=1/);await assert.rejects(e.client.stopRoute(),/diagnostics=1/);await assert.rejects(e.client.setHeading(10),/diagnostics=1/);assert.equal(e.words[0],0);assert.equal(e.calls.length,0)}
  }
});

test('client rejects malformed or excessive coordinates, speed and heading before publishing a request',async()=>{
  const e=fixture();
  for(const target of [[1,2],[1,2,NaN],[1,'2',3],[1,2,Infinity],[100001,2,3],null])await assert.rejects(e.client.driveTo(target),/three finite/);
  for(const speed of [0,-1,NaN,Infinity,51,'14'])await assert.rejects(e.client.driveTo([1,2,3],speed),/Route speed/);
  for(const heading of [NaN,Infinity,'120'])await assert.rejects(e.client.setHeading(heading),/finite degrees/);
  assert.equal(e.words[0],0);assert.equal(e.calls.length,0);
});

test('overlapping route request cannot overwrite the first payload before the native consumes it',async()=>{
  const e=fixture();const first=e.client.driveTo([11,22,33],9);
  await assert.rejects(e.client.driveTo([44,55,66],20),/still running/);
  assert.equal(await first,101);assert.deepEqual(e.calls.find(x=>x.kind==='drive').target,[11,22,33]);
  assert.equal(e.calls.filter(x=>x.kind==='drive').length,1);
});

test('worker independently rejects missing player, vehicle and invalid mailbox payloads',async()=>{
  const e=fixture();e.setVehicle(0);await assert.rejects(e.client.driveTo([1,2,3]),/Enter a vehicle/);assert.equal(e.calls.filter(x=>x.kind==='drive').length,0);
  e.setVehicle(101);e.setPed(0);await assert.rejects(e.client.driveTo([1,2,3]),/player is not ready/);
  e.setPed(42);e.view.setFloat64(e.block+1152,NaN,true);await assert.rejects(e.client.run(14),/Invalid diagnostic route/);
  delete e.ex.trainer_drive_long_range;await assert.rejects(e.client.driveTo([1,2,3]),/unavailable/);assert.equal(e.calls.filter(x=>x.kind==='drive').length,0);
});
