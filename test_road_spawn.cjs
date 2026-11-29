'use strict';
const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{spawnSync}=require('node:child_process');
let source,folder;
before(()=>{fs.mkdirSync('work',{recursive:true});folder=fs.mkdtempSync(path.join(__dirname,'work/road-spawn-vm-'));const output=path.join(folder,'native-worker.js');
  const result=spawnSync(path.join(__dirname,'runtime/python.exe'),['-c',"from pathlib import Path;from road_spawn_adapter import adapt_road_spawn;import sys;Path(sys.argv[1]).write_text(adapt_road_spawn(Path('static-runtime/native-worker.js').read_text()))",output],{cwd:__dirname,encoding:'utf8',windowsHide:true});assert.equal(result.status,0,result.stderr);source=fs.readFileSync(output,'utf8')});
after(()=>{if(folder){fs.unlinkSync(path.join(folder,'native-worker.js'));fs.rmdirSync(folder)}});
function engine({query='valid',loaded=true}={}){
  let time=100;const memory={buffer:new SharedArrayBuffer(65536)},view=new DataView(memory.buffer),vehicles=[],entered=[],queries=[],released=[],messages=[];
  const padded=(pointer,value)=>value.forEach((v,i)=>view.setFloat32(Number(pointer)+i*8,v,true));
  const ex={__trainer_hook_flag:{value:1},trainer_alloc:()=>1024n,trainer_active_script:()=>1n,trainer_player_ped:()=>42,trainer_coords:p=>padded(p,[10,20,30]),trainer_forward:p=>padded(p,[0,1,0]),trainer_heading:()=>90,
    trainer_model_exists:()=>1,trainer_model_vehicle:()=>1,trainer_request_model(){},trainer_model_loaded:()=>loaded,trainer_release_model:model=>released.push(model),
    trainer_create_vehicle:(model,pointer,heading,...flags)=>{vehicles.push({model,position:[0,8,16].map(n=>view.getFloat32(Number(pointer)+n,true)),heading,flags});return 101},trainer_enter_vehicle:(...args)=>entered.push(args),
    trainer_closest_vehicle_node:(input,output,heading,flags,mult,tolerance)=>{
      queries.push({input:[0,8,16].map(n=>view.getFloat32(Number(input)+n,true)),output,heading,flags,mult,tolerance});
      if(query==='false')return 0;
      const position=query==='distant'?[1010,20,30]:[22,33,44];
      for(let i=0;i<3;i++)view.setFloat32(Number(output)+i*4,position[i],true);
      view.setUint32(Number(output)+12,0xffffffff,true); // fourth native Vector3 lane is padding
      if(query!=='missing-heading')view.setFloat32(Number(heading),query==='bad-heading'?NaN:137.5,true);
      if(query==='bad-position')view.setFloat32(Number(output)+4,Infinity,true);
      return query==='unexpected-result'?2:1;
    },
  };
  if(query==='unavailable')delete ex.trainer_closest_vehicle_node;
  const context={performance:{now:()=>time},postMessage:message=>messages.push(message),Int32Array,DataView,Atomics,console};vm.runInNewContext(source,context);
  const api=context.StandaloneNativeWorker,imports={emscripten_get_now:()=>time};api.wrap(imports,()=>ex);api.initialize(ex,memory);const words=new Int32Array(memory.buffer,1024,64);
  const pump=()=>{time+=10;imports.emscripten_get_now()};
  function request(value){words[1]=2;words[2]=123;words[3]=value;words[13]=0;Atomics.store(words,0,1);pump();return words[0]}
  return {ex,words,memory,vehicles,entered,queries,released,messages,pump,request,setLoaded:value=>loaded=value};
}
test('standard vehicle spawn modes preserve their original position, heading and seat behavior',()=>{
  for(const value of [0,1]){const e=engine({query:'unavailable'});assert.equal(e.request(value),3);assert.deepEqual(e.vehicles,[{model:123,position:[10,25,30.5],heading:90,flags:[0,0,0]}]);assert.equal(e.queries.length,0);assert.equal(e.entered.length,value);}
});
test('diagnostic road spawn uses padded input, packed output, native heading and driver seat',()=>{
  const e=engine();assert.equal(e.request(2),3);assert.equal(e.queries.length,1);const query=e.queries[0];assert.deepEqual(query.input,[10,20,30]);assert.equal(query.output,1792n);assert.equal(query.heading,1808n);assert.deepEqual([query.flags,query.mult,query.tolerance],[0,3,0]);
  assert.deepEqual(e.vehicles,[{model:123,position:[22,33,44.5],heading:137.5,flags:[0,0,0]}]);assert.deepEqual(e.entered,[[42,101,-1]]);assert.deepEqual(e.released,[123]);
});
test('road-node native is called only after the selected vehicle model finishes loading',()=>{
  const e=engine({loaded:false});assert.equal(e.request(2),1);assert.equal(e.queries.length,0);e.setLoaded(true);e.pump();assert.equal(e.words[0],3);assert.equal(e.queries.length,1);assert.equal(e.vehicles.length,1);
});
test('unavailable, failed, partial, nonfinite, distant or unexpected road-node results fail explicitly without a substitute spawn',()=>{
  for(const query of ['unavailable','false','missing-heading','bad-heading','bad-position','distant','unexpected-result']){const e=engine({query});assert.equal(e.request(2),-1,query);assert.equal(e.vehicles.length,0,query);assert.equal(e.entered.length,0,query);assert.deepEqual(e.released,[123],query);assert.ok(e.messages.some(m=>/Road-node native|road node/.test(m.nativeError||'')),query);}
});
