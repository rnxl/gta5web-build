'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
function generated(){
  const code="from pathlib import Path;from prepare_standalone import adapt_workers;from gpu_health_adapter import adapt_gpu_health;from presentation_adapter import adapt_presentation;from ms_depth_shader_adapter import adapt_ms_depth_shaders;p=Path('standalone/b/d045dd0637');w=adapt_workers(*[(p/n).read_text() for n in ['loader.js','wgpu_worker.js','io_worker.js']]);print(adapt_ms_depth_shaders(adapt_presentation(adapt_gpu_health(w['wgpu_worker.js']))))";
  const r=spawnSync(path.join(root,'runtime/python.exe'),['-c',code],{cwd:root,encoding:'utf8',maxBuffer:2*1024*1024,windowsHide:true});if(r.status!==0)throw Error(r.stderr);return r.stdout;
}
function bridge(device){
  const context={performance,URLSearchParams,console,Atomics,SharedArrayBuffer,Int32Array,Uint32Array,Float32Array,Uint8Array,DataView,TextDecoder,AbortController,setTimeout,clearTimeout,setInterval:()=>0,
    GPUDevice:class{},BroadcastChannel:class{postMessage(){}},MessageChannel:class{constructor(){this.port1={};this.port2={postMessage(){}}}},
    self:{navigator:{hardwareConcurrency:2},location:{search:'?session=shader-test'},addEventListener(){},postMessage(){}}};
  context.GPUDevice.prototype.createRenderPipelineAsync=()=>{};
  vm.createContext(context);context.importScripts=(...names)=>{for(const name of names)vm.runInContext(fs.readFileSync(path.join(root,'static-runtime',path.basename(name)),'utf8'),context)};vm.runInContext(generated()+`
globalThis.shaderBridge={reflect:parseWgsl,pack:packUniforms,
variant(hash,text,isDepth){device=globalThis.nativeDevice;S.srv[2][7]=1;objs.set(1,{res:2});objs.set(2,{kind:'texture',format:isDepth?'depth32float':'rgba16float'});const info=parseWgsl(text);const prog={label:'depth reduction',text,info,groupBindings:{0:info.bindings},pack:null};return standaloneMsDepthProgram({hash},prog)},
pipeline(cs,prog){return computePipelineFor(cs,prog)},
async fetchSources(records,fetcher,hashes){globalThis.fetch=fetcher;shaderUrl='/b/pinned/shaders';shaderDir=null;shaderIndex=null;shaderIndexP=null;packs.clear();fetchedByHash.clear();const result=[];for(const hash of hashes){const sh={hash,stage:2};await fetchShaderSource(sh);result.push(sh.fetched)}return result}};`,context);
  context.nativeDevice=device;return context.shaderBridge;
}
module.exports={bridge,generated};
