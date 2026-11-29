// A browser-shaped VM for the actual adapted worker. No game/main() is started.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{spawnSync}=require('node:child_process');
let source;
function generatedSource(){
  if(source)return source;
  const python=path.join(__dirname,'runtime/python.exe');
  const code="from pathlib import Path;from prepare_standalone import adapt_workers;from gpu_health_adapter import adapt_gpu_health;p=Path('standalone/b/d045dd0637');w=adapt_workers(*[(p/n).read_text() for n in ['loader.js','wgpu_worker.js','io_worker.js']]);print(adapt_gpu_health(w['wgpu_worker.js']))";
  const result=spawnSync(python,['-c',code],{cwd:__dirname,encoding:'utf8',maxBuffer:2*1024*1024,windowsHide:true});
  if(result.status!==0)throw Error(result.stderr);return source=result.stdout;
}
function fixture(){
  const sent=[],listeners={},buffers=[];let lostResolve,failQueue=false;
  function buffer(desc){const b={size:desc.size,usage:desc.usage,data:desc.size<=4*1048576?new Uint8Array(desc.size):null,destroyed:false,destroy(){this.destroyed=true},unmap(){},mapAsync:()=>Promise.resolve(),getMappedRange(){return this.data.buffer}};buffers.push(b);return b}
  function encoder(){
    const ops=[];
    return {copyBufferToBuffer(a,ao,b,bo,n){if(ao%4||bo%4||n%4)throw Error('unaligned native copy');if(a===b&&ao<bo+n&&bo<ao+n)throw Error('overlapping native copy');ops.push(()=>b.data.set(a.data.slice(ao,ao+n),bo))},
      beginComputePass(){let pipeline,group;return {setPipeline:p=>pipeline=p,setBindGroup:(i,g)=>group=g,dispatchWorkgroups(){const p=pipeline,g=group;ops.push(()=>{
        const w=new Uint32Array(g.entries[0].resource.buffer.data.buffer);
        if(p.label==='partial-buffer-word')w[0]=(w[0]&~w[2])|(w[1]&w[2]);
        else if(p.label==='partial-buffer-copy'){
          const [so,de,count,base]=w;
          for(let index=0;index<Math.ceil((de+count)/4);index++){let value=w[base+index];for(let byte=0;byte<4;byte++){const position=index*4+byte;if(position>=de&&position<de+count){const si=so+position-de,bits=(w[4+Math.floor(si/4)]>>>((si%4)*8))&255,shift=byte*8;value=(value&~(255<<shift))|(bits<<shift)}}w[base+index]=value}
        }else throw Error('unexpected test pipeline');
      })},end(){}}},finish:()=>({ops})};
  }
  const device={features:new Set(['texture-compression-bc','texture-compression-bc-sliced-3d','depth32float-stencil8']),limits:{maxBufferSize:4294967296,maxTextureDimension1D:8192,maxTextureDimension2D:8192,maxTextureDimension3D:2048,maxTextureArrayLayers:2048,maxStorageBufferBindingSize:128*1048576},
    addEventListener:(k,f)=>listeners[k]=f,lost:new Promise(r=>lostResolve=r),destroy(){lostResolve({reason:'destroyed',message:'Diagnostic device loss'})},createBuffer:buffer,createQuerySet:()=>({}),createTexture:desc=>({desc,format:desc.format,destroyed:false,destroy(){this.destroyed=true},createView:()=>({})}),
    createShaderModule:desc=>desc,createComputePipeline:desc=>({...desc,getBindGroupLayout:()=>({})}),createBindGroup:desc=>desc,createCommandEncoder:encoder,
    queue:{writeBuffer(b,offset,data,dataOffset=0,size){if(offset%4)throw Error('unaligned queue write');const n=size??data.byteLength-dataOffset;if(n%4)throw Error('unaligned write size');b.data.set(new Uint8Array(data.buffer,data.byteOffset+dataOffset,n),offset)},submit:commands=>{for(const c of commands)for(const op of c.ops)op()},onSubmittedWorkDone:()=>failQueue?Promise.reject(Error('queue rejected')):Promise.resolve()}
  };
  const channels=new Map(),context={console,URLSearchParams,performance,Atomics,ArrayBuffer,SharedArrayBuffer,Int32Array,Uint32Array,Uint8Array,Float32Array,DataView,BigUint64Array,Map,Set,WeakSet,WeakMap,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},
    GPUBufferUsage:{VERTEX:1,INDEX:2,COPY_SRC:4,COPY_DST:8,STORAGE:16,UNIFORM:32,INDIRECT:64,QUERY_RESOLVE:128,MAP_READ:256},GPUTextureUsage:{COPY_SRC:1,COPY_DST:2,TEXTURE_BINDING:4,RENDER_ATTACHMENT:8,STORAGE_BINDING:16},GPUMapMode:{READ:1},
    BroadcastChannel:class{constructor(name){this.name=name;channels.set(name,this)}postMessage(message){sent.push({name:this.name,message})}close(){}},MessageChannel:class{constructor(){this.port1={unref(){}};this.port2={unref(){},postMessage(){}}}},
    self:{location:{search:'?session=fixture&diagnostics=1'},navigator:{gpu:{requestAdapter:async()=>({features:device.features,limits:device.limits,requestDevice:async()=>device})}},postMessage(){},addEventListener(){}},
  };
  const ctx=vm.createContext(context);
  context.importScripts=(...names)=>{for(const name of names)vm.runInContext(fs.readFileSync(path.join(__dirname,'static-runtime',path.basename(name)),'utf8'),ctx,{filename:name})};
  const expose=`;globalThis.__gpuTest={initDevice,createBuffer,createTexture,createQuery,queryStore,mapResolves,onSubmitted,uploadBuffer,copyRegion,copyBufferBytes,flush,srvView,beginQuery,endQuery,beginOcclusionInPass,recordResolves,
    objects:objs,queries,health:standaloneGpuHealth,pendingEvents,occlusion,
    setMemory(memory){mem=memory;ringW=0;refreshViews()},memoryBytes(){return u8},
    setPass(value){pass=value},getQueuePool(){return bufferPool},getRetired(){return relocOld},
    async destroy(id){u32[16]=4;u32[17]=1;u32[18]=id;return runCommands(64,76)},
    async fence(addr,value){u32.set([8,3,addr,0,value],16);return runCommands(64,84)}
  };`;
  vm.runInContext(generatedSource()+expose,ctx,{filename:'adapted-wgpu-worker.js'});
  const api=context.__gpuTest;api.setMemory({buffer:new SharedArrayBuffer(8192)});
  return {api,device,buffers,sent,channels,lost:info=>lostResolve(info),failQueue:()=>failQueue=true,listeners};
}
module.exports={fixture,generatedSource};
