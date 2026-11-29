/* Native GPU image equivalence for the generated worker's exact arena/draw paths.
 * Run separately from gameplay: node verify_gpu_arenas.cjs
 * Parse/extraction check without touching a GPU: node verify_gpu_arenas.cjs --check-source
 */
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const memory=require('./static-runtime/game-memory.js'),health=require('./static-runtime/gpu-health.js');
const sourcePath=path.join(__dirname,'standalone/runtime/wgpu_worker.js');
const source=fs.readFileSync(sourcePath,'utf8');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function extract(start,end){
  const a=source.indexOf(start),b=source.indexOf(end,a);
  assert(a>=0&&b>a,'Pinned generated marker changed: '+start);
  return source.slice(a,b);
}
const pieces={
  allocator:extract('const useArenas =','let standaloneBytePatchPipeline='),
  draw:extract('function doDraw(p) {','const debugPs ='),
  pass:extract('function newPassSt() {','let passSt ='),
  destroy:extract('case 4 /* DESTROY_OBJECT */: {','case 5 /* CLEAR_RT */:')
};
const harnessSource=pieces.allocator+'\n'+pieces.pass+'\n'+pieces.draw+`
function destroyObject(id){const p=0;u32[p]=id;switch(4){${pieces.destroy}}}
globalThis.arenaHarness={createBuffer,doDraw,relocateQueued,destroyObject,newPassSt,arenas,relocOld,objects:objs};`;
new vm.Script(harnessSource,{filename:'generated-worker-arena-paths.js'});

function runtime(device,enabled){
  const used=new Set(),objects=new Map(),skips=[],faults=[],owned=new Set();
  const context={device,StandaloneMemory:memory,StandaloneGPUHealth:health,GPUBufferUsage,GPUTextureUsage,
    isNode:true,process:{env:enabled?{}:{WGPU_NO_ARENAS:'1'}},self:{location:{search:'?session=arena-verification'}},
    BroadcastChannel:class{postMessage(){}},URLSearchParams,performance,Math,Number,Map,Set,WeakMap,WeakSet,Array,Uint8Array,Uint32Array,Int32Array,
    objs:objects,bufBytesAlive:0,bufBytesPeak:0,bufferPool:{prune(){}},encoder:null,pass:null,
    u32:new Uint32Array(32),usedInEncoder:used,pdirty:false,lastPl:null,lastPlPass:null,passInfo:null,
    dbgIdx:0,opStats:false,apiN:new Uint32Array(8),drawCount:0,clampedDraws:0,gEpoch:0,
    debugPs:'',debugDraw:0,nanHuntState:0,shotEvery:0,shotAllRt:false,
    vbAvail:[],hangCur:{draws:0,verts:0,maxV:0},PIPELINE_PENDING:Symbol('pending'),
    standalonePresentationHealth:{fault:(kind,message)=>faults.push({kind,message})},
    shaderProgram:object=>object.prog,prepareDepthProxies(){},ensurePass:()=>true,
    skipDraw:why=>skips.push(why),logOnce(){},isBound:()=>false,
    getEncoder(){return context.encoder||=device.createCommandEncoder()},
    endPass(){if(context.pass){context.pass.end();context.pass=null}},
    setScissorOnce(x,y,w,h){context.pass.setScissorRect(x,y,w,h)},
    flush(){
      context.endPass();
      if(context.encoder){device.queue.submit([context.encoder.finish()]);context.encoder=null;}
      for(const buffer of context.arenaHarness?.relocOld.splice(0)||[])buffer.destroy();
      used.clear();
    }
  };
  vm.createContext(context);vm.runInContext(harnessSource,context);
  const api=context.arenaHarness;
  const originalCreate=api.createBuffer;
  api.createBuffer=(...args)=>{originalCreate(...args);const object=objects.get(args[0]);if(object.gpu)owned.add(object.gpu);return object};
  function write(object,bytes){device.queue.writeBuffer(object.gpu,object.base,bytes)}
  function destroy(){context.flush();for(const object of objects.values())if(object.gpu)owned.add(object.gpu);for(const arena of api.arenas)owned.add(arena.buf);for(const buffer of owned)buffer.destroy()}
  return {context,api,write,skips,faults,destroy};
}

const shader=`
struct Out {@builtin(position) p:vec4f,@location(0) color:vec4f};
@vertex fn vs(@location(0) p:vec2f,@location(1) color:vec4f,@location(2) delta:vec2f)->Out{
  var o:Out;o.p=vec4f(p+delta,0,1);o.color=color;return o;
}
@fragment fn fs(i:Out)->@location(0) vec4f{return i.color;}`;
const WIDTH=64,HEIGHT=64;
function pipeline(device,spec){
  const module=device.createShaderModule({code:shader});
  const buffers=[
    {arrayStride:spec.positionStride,stepMode:'vertex',attributes:[{shaderLocation:0,offset:0,format:'float32x2'}]},
    {arrayStride:spec.colorStride,stepMode:'vertex',attributes:[{shaderLocation:1,offset:0,format:'float32x4'}]},
    {arrayStride:spec.instanceStride,stepMode:'instance',attributes:[{shaderLocation:2,offset:0,format:'float32x2'}]}
  ];
  const result=device.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs',buffers},fragment:{module,entryPoint:'fs',targets:[{format:'rgba8unorm'}]},primitive:{topology:'triangle-list'}});
  result.vbReq=[{slot:0,stride:spec.positionStride,last:8},{slot:1,stride:spec.colorStride,last:16},{slot:2,stride:spec.instanceStride,last:8,instance:true}];
  return result;
}
function floatBytes(stride,records,values){
  const bytes=new Uint8Array(stride*records),view=new DataView(bytes.buffer);
  for(let i=0;i<records;i++)for(let j=0;j<values[i].length;j++)view.setFloat32(i*stride+j*4,values[i][j],true);
  return bytes;
}
function setup(runtime,spec,prefix=100){
  const {api,context,write}=runtime;
  // Retained fillers make arena offsets nonzero and unrelated to either
  // vertex stride, exercising the rebasing shared by multiple mesh slots.
  for(let i=0;i<5;i++){const filler=api.createBuffer(prefix+i,12+i*4,2,0,0);write(filler,new Uint8Array(filler.bytes));}
  const vertexOffset=spec.offsetVertices,records=vertexOffset+spec.baseVertex+4;
  const points=Array.from({length:records},()=>[1.5,1.5]);
  const colors=Array.from({length:records},()=>[0,0,0,1]);
  const start=vertexOffset+spec.baseVertex+spec.startVertex;
  for(let i=0;i<3;i++){
    points[start+i]=[[-.65,-.55],[.5,-.55],[-.1,.65]][i];
    colors[start+i]=[[1,.15,.2,1],[.2,1,.3,1],[.2,.3,1,1]][i];
  }
  const id=prefix+10;
  const pbytes=floatBytes(spec.positionStride,records,points),cbytes=floatBytes(spec.colorStride,records,colors);
  const pos=api.createBuffer(id,pbytes.length,1,0,0),color=api.createBuffer(id+1,cbytes.length,1,0,0);
  write(pos,pbytes);write(color,cbytes);
  const instances=Array.from({length:spec.startInstance+spec.instances},(_,i)=>i<spec.startInstance?[1.5,1.5]:[.06*(i-spec.startInstance),.04*(i-spec.startInstance)]);
  const ibytes=floatBytes(spec.instanceStride,instances.length,instances);
  const instance=api.createBuffer(id+2,ibytes.length,1,0,0);write(instance,ibytes);
  const indexSize=spec.index32?4:2,indexOffset=8;
  const indexBytes=new Uint8Array(Math.ceil((indexOffset+indexSize*(spec.startIndex+3))/4)*4);
  const indexView=new DataView(indexBytes.buffer);
  for(let i=0;i<3;i++)indexView[spec.index32?'setUint32':'setUint16'](indexOffset+(spec.startIndex+i)*indexSize,spec.startVertex+i,true);
  const index=api.createBuffer(id+3,indexBytes.length,2,0,0);write(index,indexBytes);
  context.S={shader:[10,11,0],layout:12,
    vb:[{buf:id,stride:spec.positionStride,offset:vertexOffset*spec.positionStride},{buf:id+1,stride:spec.colorStride,offset:vertexOffset*spec.colorStride},{buf:id+2,stride:spec.instanceStride,offset:0}],
    ib:{buf:id+3,fmt:spec.index32?42:57,offset:indexOffset},viewports:[],scissors:[],rs:0,blend:{factor:[0,0,0,0]},dss:{ref:0}};
  const prog={groupBindings:{},vid:spec.foldVertex,iid:spec.foldInstance,label:'arena-equivalence'};
  api.objects.set(10,{prog});api.objects.set(11,{prog:{groupBindings:{},label:'arena-equivalence-fragment'}});
  api.objects.set(12,{slots:[{slot:0,cls:0},{slot:1,cls:0},{slot:2,cls:1}]});
  return {ids:[id,id+1,id+2,id+3],pos,color,instance,index};
}
async function image(device,runtime,spec,pl){
  const {context,api}=runtime;
  const tex=device.createTexture({size:[WIDTH,HEIGHT],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
  context.passInfo={width:WIDTH,height:HEIGHT};context.lastPlPass=context.passInfo;context.lastPl=pl;context.pdirty=false;
  context.pass=context.getEncoder().beginRenderPass({colorAttachments:[{view:tex.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}]});
  context.passSt=api.newPassSt();
  const kind=spec.indexed?(spec.instances>1?3:1):(spec.instances>1?2:0);
  context.u32.set([kind,3,spec.instances,spec.indexed?spec.startIndex:spec.startVertex,spec.indexed?spec.baseVertex:0,spec.startInstance]);
  const pending=api.doDraw(0);assert.equal(pending,undefined,'Harness does not bypass an asynchronously pending pipeline');
  api.relocateQueued();runtime.context.flush();
  const readback=device.createBuffer({size:256*HEIGHT,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  const encoder=device.createCommandEncoder();encoder.copyTextureToBuffer({texture:tex},{buffer:readback,bytesPerRow:256},[WIDTH,HEIGHT]);device.queue.submit([encoder.finish()]);
  await readback.mapAsync(GPUMapMode.READ);const bytes=new Uint8Array(readback.getMappedRange()).slice();readback.unmap();readback.destroy();tex.destroy();
  return bytes;
}
async function verifyArenas(device){
  const cases=[];
  for(const positionStride of [8,12,20,28])for(const indexed of [false,true])for(const fold of [false,true]){
    const spec={positionStride,colorStride:positionStride===8?16:24,instanceStride:12,indexed,index32:positionStride===20,
      foldVertex:fold,foldInstance:fold,offsetVertices:2,baseVertex:indexed?1:0,startVertex:indexed?0:1,startIndex:1,startInstance:1,instances:positionStride===28?2:1};
    const pl=pipeline(device,spec),reference=runtime(device,false),arenas=runtime(device,true);
    device.pushErrorScope('validation');
    try{
      const refMesh=setup(reference,spec),arenaMesh=setup(arenas,spec);
      const images=[];
      for(const stage of ['before-relocation','after-relocation','after-free-and-reuse']){
        if(stage==='after-free-and-reuse'){
          for(const id of refMesh.ids)reference.api.destroyObject(id);
          for(const id of arenaMesh.ids)arenas.api.destroyObject(id);
          setup(reference,spec,200);setup(arenas,spec,200);
          // First draw relocates replacement vertex buffers into recycled holes;
          // compare a following draw as well, after all rebasing is active.
          await image(device,reference,spec,pl);await image(device,arenas,spec,pl);
        }
        const expected=await image(device,reference,spec,pl),actual=await image(device,arenas,spec,pl);
        const colored=Array.from({length:WIDTH*HEIGHT},(_,i)=>expected[i*4]+expected[i*4+1]+expected[i*4+2]>0).filter(Boolean).length;
        assert(colored>250,'Reference must draw real nonempty geometry');
        assert.equal(Buffer.compare(Buffer.from(actual),Buffer.from(expected)),0,'Arena geometry differs: '+JSON.stringify(spec)+' / '+stage);
        images.push({stage,sha256:sha(actual),coloredPixels:colored});
      }
      assert.deepEqual(reference.skips,[]);assert.deepEqual(arenas.skips,[]);assert.deepEqual(arenas.faults,[]);
      assert.equal(arenas.context.clampedDraws,0,'Valid meshes must not be silently clamped');
      assert(arenas.api.arenas.length>0);assert(arenas.api.objects.get(210).base>0);
      assert.equal(await device.popErrorScope(),null,'Exact generated draw path must validate');
      cases.push({spec,images,draws:arenas.context.drawCount,clampedDraws:arenas.context.clampedDraws});
    }finally{reference.destroy();arenas.destroy()}
  }
  return {passed:true,evidence:'exercised: exact generated arena allocator, relocation, destroy and doDraw functions; native Dawn GPU image readbacks. Synthetic meshes, not GTA world-streaming proof.',
    source:'standalone/runtime/wgpu_worker.js',sourceSha256:sha(source),extractedSha256:Object.fromEntries(Object.entries(pieces).map(([key,value])=>[key,sha(value)])),cases};
}
module.exports={verifyArenas,extractedHashes:Object.fromEntries(Object.entries(pieces).map(([key,value])=>[key,sha(value)]))};
if(require.main===module){
  if(process.argv.includes('--check-source'))console.log(JSON.stringify({parsed:true,gpuStarted:false,sourceSha256:sha(source),extractedHashes:module.exports.extractedHashes}));
  else (async()=>{
    const {create,globals}=require(process.env.WEBGPU_MODULE||'./work/gpu-verification/node_modules/webgpu');Object.assign(globalThis,globals);
    const gpu=create(['backend=d3d12']),adapter=await gpu.requestAdapter();assert(adapter,'D3D12 adapter required');const device=await adapter.requestDevice();
    const unexpected=[];device.addEventListener('uncapturederror',event=>unexpected.push(event.error.message));
    try{const report=await verifyArenas(device);await device.queue.onSubmittedWorkDone();assert.deepEqual(unexpected,[]);report.adapter={vendor:adapter.info.vendor,architecture:adapter.info.architecture,device:adapter.info.device,description:adapter.info.description};report.backend='d3d12';
      const output=path.join(__dirname,'verification/gpu-arena-equivalence.json');fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({passed:true,cases:report.cases.length,imageComparisons:report.cases.reduce((n,c)=>n+c.images.length,0),output}));
    }finally{device.destroy()}
  })().catch(error=>{console.error(error);process.exitCode=1});
}
