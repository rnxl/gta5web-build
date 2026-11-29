const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function engine(){
  let time=100,active=1n,loaded=true,currentModel=0,handle=100,shooting=false;
  const memory={buffer:new SharedArrayBuffer(65536)},view=new DataView(memory.buffer),stats=new Map(),deleted=[],vehicles=[],birds=[],entered=[],released=[],messages=[];
  const vector=(p,v)=>v.forEach((n,i)=>view.setFloat32(Number(p)+i*8,n,true));
  const ex={__trainer_hook_flag:{value:1},trainer_alloc:()=>1024n,trainer_active_script:()=>active,
    trainer_player_id:()=>0,trainer_player_ped:()=>42,trainer_coords:p=>vector(p,[10,20,30]),trainer_forward:p=>vector(p,[0,1,0]),trainer_heading:()=>90,
    trainer_model_exists:h=>h!==-1,trainer_model_vehicle:()=>1,trainer_request_model:()=>{},trainer_model_loaded:()=>loaded,trainer_release_model:h=>released.push(h),
    trainer_player_model:(id,h)=>currentModel=h,trainer_entity_model:()=>currentModel,
    trainer_stat_int:(h,v)=>stats.set(h,v),trainer_stat_bool:(h,v)=>stats.set(h,v),
    trainer_stat_get_int:(h,p)=>{view.setInt32(Number(p),stats.get(h)||0,true);return 1},trainer_stat_get_bool:(h,p)=>{view.setUint8(Number(p),stats.get(h)||0);return 1},
    trainer_create_vehicle:(...args)=>{vehicles.push([...args.slice(0,1),[0,8,16].map(n=>view.getFloat32(Number(args[1])+n,true)),...args.slice(2)]);return ++handle},
    trainer_enter_vehicle:(...args)=>entered.push(args),trainer_create_ped:(...args)=>{birds.push(args);return ++handle},trainer_velocity:()=>{},
    trainer_delete:p=>deleted.push(view.getInt32(Number(p),true)),trainer_shooting:()=>shooting,
    trainer_give_weapon:()=>{},trainer_fire:()=>shooting=true,
    trainer_mallinfo:p=>{view.setBigUint64(Number(p),2500n*1048576n,true);view.setBigUint64(Number(p)+56,2000n*1048576n,true)}
  };
  const context={performance:{now:()=>time},postMessage:m=>messages.push(m),Int32Array,DataView,Atomics,console};
  vm.runInNewContext(fs.readFileSync('static-runtime/native-worker.js','utf8'),context);
  const api=context.StandaloneNativeWorker,imports={emscripten_get_now:()=>time};api.wrap(imports,()=>ex);api.initialize(ex,memory);
  const words=new Int32Array(memory.buffer,1024,64);
  function pump(ms=10){time+=ms;imports.emscripten_get_now()}
  function request(op,arg=0,value=0){words[1]=op;words[2]=arg;words[3]=value;words[13]=0;Atomics.store(words,0,1);pump();return words[0]}
  return {api,ex,words,memory,stats,deleted,vehicles,birds,entered,released,messages,pump,request,setActive:v=>active=v,setLoaded:v=>loaded=v,setShooting:v=>shooting=v};
}
test('direct money writes all three offline stats, reads them back and refills only while enabled',()=>{
  const e=engine();assert.equal(e.request(1,0,1),3);assert.equal(e.words[5],3);assert.deepEqual([...e.words.slice(16,19)],[2e9,2e9,2e9]);
  e.stats.set(e.api.hash('SP0_TOTAL_CASH'),123);e.pump(1100);assert.equal(e.stats.get(e.api.hash('SP0_TOTAL_CASH')),2e9);
  e.request(1,0,0);e.stats.set(e.api.hash('SP0_TOTAL_CASH'),123);e.pump(1100);assert.equal(e.stats.get(e.api.hash('SP0_TOTAL_CASH')),123);
});
test('native queue waits for active script context; idle hook polling is throttled',()=>{
  const e=engine();e.setActive(0n);assert.equal(e.request(1),1);assert.equal(e.stats.size,0);e.setActive(1n);e.pump();assert.equal(e.words[0],3);
  const ticks=e.words[6];e.pump(1);assert.equal(e.words[6],ticks);
});
test('vehicle spawner waits for model streaming, uses padded native vectors, and enters the driver seat',()=>{
  const e=engine();e.setLoaded(false);assert.equal(e.request(2,123,1),1);assert.equal(e.vehicles.length,0);e.setLoaded(true);e.pump();
  assert.equal(e.words[0],3);assert.deepEqual(e.vehicles[0],[123,[10,25,30.5],90,0,0,0]);assert.deepEqual(e.entered[0],[42,101,-1]);assert.deepEqual(e.released,[123]);
});

test('driving telemetry reads real native player coordinates into an isolated mailbox region',()=>{
  const e=engine();e.words[32]=77;assert.equal(e.request(13),3);assert.equal(e.words[5],42);assert.equal(e.words[48],1);assert.equal(e.words[49],42);
  const v=new DataView(e.memory.buffer);assert.deepEqual([0,8,16].map(n=>v.getFloat64(1024+1024+n,true)),[10,20,30]);assert.equal(e.words[32],77);
});
test('invalid models and streaming timeouts return failures without creating entities',()=>{
  const e=engine();assert.equal(e.request(2,-1),-1);assert.equal(e.vehicles.length,0);e.setLoaded(false);e.request(2,123);e.pump(21000);assert.equal(e.words[0],-1);assert.equal(e.vehicles.length,0);
});
test('vehicle spam is bounded and clearing touches only trainer-created entities',()=>{
  const e=engine();for(let i=0;i<12;i++)assert.equal(e.request(2,123,1),3);assert.equal(e.words[21],12);assert.equal(e.request(2,124,1),-1);assert.equal(e.vehicles.length,12);
  e.request(12);assert.equal(e.words[21],0);assert.equal(e.deleted.length,12);assert.equal(e.request(2,123,1),3);
});
test('morph reads back the player model and property writes use exact unprefixed stats',()=>{
  const e=engine();assert.equal(e.request(4,12345),3);assert.equal(e.words[5],12345);e.request(3);assert.equal(e.words[5],16);assert.equal(e.stats.get(e.api.hash('PROP_BOUGHT_GOLF')),1);assert.equal(e.stats.has(e.api.hash('SP0_PROP_BOUGHT_GOLF')),false);
});
test('pigeon gun creates real ped entities, caps them at 12, expires them and clears on disable',()=>{
  const e=engine();e.request(5,0,1);e.setShooting(true);for(let i=0;i<14;i++)e.pump(260);
  assert.equal(e.birds.length,14);assert.equal(e.words[20],12);assert.equal(e.deleted.length,2);e.setShooting(false);e.pump(8100);assert.equal(e.words[20],0);assert.equal(e.deleted.length,14);
  e.request(6,0,1);assert.equal(e.words[20],1);e.request(5,0,0);assert.equal(e.words[20],0);assert.equal(e.words[7]&2,0);
});
test('one-byte false property results cannot inherit stale high bytes from a wallet integer',()=>{
  const e=engine();e.request(1);e.ex.trainer_stat_get_bool=()=>1;e.request(3);assert.equal(e.words[5],0);
});
test('allocator sample reads the verified 64-bit mallinfo fields without treating arena size as an error',()=>{
  const e=engine();e.request(8);assert.equal(e.words[22],2500);assert.equal(e.words[23],2000);assert.equal(e.words[24],1);assert.equal(e.words[0],3);
});
test('model hashing matches the published GTA joaat convention',()=>{
  const e=engine();assert.equal(e.api.hash('ADDER')>>>0,3078201489);assert.equal(e.api.hash('a_c_cat_01'),1462895032);
});
