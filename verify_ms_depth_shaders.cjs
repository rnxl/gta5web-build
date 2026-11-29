/* Native Dawn execution against an independent interpreter of the DXBC witness. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {parse,execute}=require('./shader_overrides/dxbc_reference.cjs');
const {bridge}=require('./shader_overrides/worker_bridge.cjs');
const {create,globals}=require(process.env.WEBGPU_MODULE||'./work/gpu-verification/node_modules/webgpu');Object.assign(globalThis,globals);
const shaderHashes=['0930ebb7e92e9acc','14244e342d38c1bc'];
async function verify(){
  const gpu=create(['backend=d3d12']),adapter=await gpu.requestAdapter();assert(adapter);
  const device=await adapter.requestDevice({requiredLimits:{maxComputeInvocationsPerWorkgroup:1024,maxComputeWorkgroupSizeZ:16,maxComputeWorkgroupStorageSize:24576}});
  const errors=[];device.addEventListener('uncapturederror',e=>errors.push(e.error.message));
  const runtime=bridge(device),checks=[],resources=[];
  const compiled=spawnSync(path.join(__dirname,'runtime/python.exe'),['-c',"import json;from shader_overrides import SHADERS,shader_source;print(json.dumps({h:shader_source(h) for h in SHADERS}))"],{cwd:__dirname,encoding:'utf8',windowsHide:true});assert.equal(compiled.status,0,compiled.stderr);const sources=JSON.parse(compiled.stdout);
  const width=32,height=24;
  const renderCode=`struct Params {mode:u32,}
@group(0) @binding(0) var<uniform> params:Params;
@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {var p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);}
struct Fragment {@location(0) depth:vec4f,@location(1) material:vec4f,}
fn values(p:vec2u,s:u32)->Fragment {
var o:Fragment;let key=p.x*3u+p.y*5u+s*7u;var z=f32(key%15u+1u)/16.;
if(params.mode==0u||(params.mode==2u&&key%5u==0u)){z=0.;}
if(params.mode==3u){z=select(0.,.75,p.x==13u&&p.y==9u&&s==3u);}
o.depth=vec4f(z,0,0,1);o.material=vec4f(f32((key*3u)%17u)/16.,0,0,f32((key*5u)%13u)/16.);return o;}
@fragment fn fs(@builtin(position) p:vec4f,@builtin(sample_index) s:u32)->Fragment{return values(vec2u(p.xy),s);}`;
  const nativeDepthCode=renderCode.replace('struct Fragment {@location(0) depth:vec4f,@location(1) material:vec4f,}', 'struct Fragment {@builtin(frag_depth) depth:f32,@location(0) material:vec4f,}').replace('o.depth=vec4f(z,0,0,1);','o.depth=z;');
  const renderPipelines={};
  for(const depthType of ['float','depth']){
    const module=device.createShaderModule({code:depthType==='depth'?nativeDepthCode:renderCode});
    renderPipelines[depthType]=await device.createRenderPipelineAsync({layout:'auto',vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:depthType==='depth'?[{format:'rgba16float'}]:[{format:'rgba16float'},{format:'rgba16float'}]},multisample:{count:4},...(depthType==='depth'?{depthStencil:{format:'depth32float',depthWriteEnabled:true,depthCompare:'always'}}:{})});
  }
  function buffer(size,data){const b=device.createBuffer({size,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});if(data)device.queue.writeBuffer(b,0,data);resources.push(b);return b}
  function texture(desc){const t=device.createTexture(desc);resources.push(t);return t}
  function texel(mode,resource,x,y,s){if(s>=4)return [0,0,0,0];const key=x*3+y*5+s*7;let z=(key%15+1)/16;if(mode===0||mode===2&&key%5===0)z=0;if(mode===3)z=x===13&&y===9&&s===3?.75:0;return resource===7?[z,0,0,1]:[(key*3%17)/16,0,0,(key*5%13)/16]}
  for(const hash of shaderHashes){
    const witness=parse(fs.readFileSync(path.join(__dirname,'shader_overrides',hash+'.asm'),'utf8')),tile=witness.dimensions[0],columns=Math.ceil(width/tile),rows=Math.ceil(height/tile);
    for(const depthType of ['float','depth']){
      const prog=runtime.variant(hash,sources[hash],depthType==='depth');
      const module=prog.module||device.createShaderModule({code:prog.text});const info=await module.getCompilationInfo();assert.deepEqual(info.messages.map(m=>m.message),[]);
      const pipeline=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
      // Also compile the actual runtime's packed uniform representation.
      const packed=runtime.pack(prog.text),packedModule=device.createShaderModule({code:packed.text});
      await device.createComputePipelineAsync({layout:'auto',compute:{module:packedModule,entryPoint:'main'}});
      const depth=texture({size:[width,height],format:depthType==='depth'?'depth32float':'rgba16float',sampleCount:4,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
      const material=texture({size:[width,height],format:'rgba16float',sampleCount:4,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
      const output=texture({size:[columns,rows],format:'rgba32float',usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC});
      const cb2=buffer(320),cb10=buffer(64),cb11=buffer(288),params=buffer(16),projection=[0,0,2,.125],projectionData=new Float32Array(72);projectionData.set(projection,68);device.queue.writeBuffer(cb11,0,projectionData);
      const bg=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:2,resource:{buffer:cb2}},{binding:10,resource:{buffer:cb10}},{binding:11,resource:{buffer:cb11}},{binding:39,resource:depth.createView()},{binding:40,resource:material.createView()},{binding:161,resource:output.createView()}]});
      const render=renderPipelines[depthType],renderBG=device.createBindGroup({layout:render.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:params}}]});
      const cases=[{mode:0,aa:4,screen:[32,24]},{mode:1,aa:4,screen:[32,24]},{mode:2,aa:4,screen:[21,19]},{mode:3,aa:4,screen:[32,24]},...[0,1,2,3,8].map(aa=>({mode:2,aa,screen:[21,19]})),{mode:1,aa:4,screen:[0,0]}];
      for(const test of cases){
        device.pushErrorScope('validation');device.queue.writeBuffer(params,0,new Uint32Array([test.mode]));const a=new Uint32Array(80),s=new Uint32Array(16);a[76]=test.aa;s.set(test.screen,12);device.queue.writeBuffer(cb2,0,a);device.queue.writeBuffer(cb10,0,s);
        const encoder=device.createCommandEncoder(),attachments=[{view:material.createView(),loadOp:'clear',storeOp:'store'}];
        if(depthType==='float')attachments.unshift({view:depth.createView(),loadOp:'clear',storeOp:'store'});
        const pass=encoder.beginRenderPass({colorAttachments:attachments,...(depthType==='depth'?{depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthStoreOp:'store',depthClearValue:0}}:{})});pass.setPipeline(render);pass.setBindGroup(0,renderBG);pass.draw(3);pass.end();
        const compute=encoder.beginComputePass();compute.setPipeline(pipeline);compute.setBindGroup(0,bg);compute.dispatchWorkgroups(columns,rows);compute.end();
        const rb=device.createBuffer({size:256*rows,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});encoder.copyTextureToBuffer({texture:output},{buffer:rb,bytesPerRow:256},[columns,rows]);device.queue.submit([encoder.finish()]);await rb.mapAsync(GPUMapMode.READ);
        const bytes=new Uint8Array(rb.getMappedRange()),actual=new DataView(bytes.buffer);let comparisons=0;
        for(let y=0;y<rows;y++)for(let x=0;x<columns;x++){
          const expected=execute(witness,{group:[x,y],screen:test.screen,aa:test.aa,projection,texture:(...args)=>texel(test.mode,...args)}).value;
          for(let c=0;c<4;c++){const value=actual.getFloat32(y*256+x*16+c*4,true),e=expected[c];assert.ok(Math.abs(value-e)<=Math.max(2e-6,Math.abs(e)*2e-6),`${hash}/${depthType}/${JSON.stringify(test)}/${x},${y}/${c}: ${value} != ${e}`);comparisons++}
        }
        rb.unmap();rb.destroy();assert.equal(await device.popErrorScope(),null);
        checks.push({hash,depthType,...test,tiles:columns*rows,comparedComponents:comparisons});
      }
    }
  }
  await device.queue.onSubmittedWorkDone();assert.deepEqual(errors,[]);for(const r of resources)r.destroy();device.destroy();
  return {passed:true,evidence:'exercised: native Dawn D3D12 compute output compared with an independent executor of the original numbered DXBC instructions; browser gameplay is separate',adapter:{vendor:adapter.info.vendor,device:adapter.info.device,description:adapter.info.description},checks,unexpectedErrors:errors,
    shaderSha256:Object.fromEntries(shaderHashes.map(h=>[h,crypto.createHash('sha256').update(sources[h]).digest('hex')])),componentsCompared:checks.reduce((n,c)=>n+c.comparedComponents,0)};
}
verify().then(report=>{fs.writeFileSync(path.join(__dirname,'verification/ms-depth-shaders.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2))}).catch(error=>{console.error(error);process.exitCode=1});
