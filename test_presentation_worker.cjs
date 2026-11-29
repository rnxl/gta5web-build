const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{spawnSync}=require('node:child_process');
const original=path.join(__dirname,'standalone/b/d045dd0637/wgpu_worker.js');
let source=null,folder;
before(()=>{
  if(!fs.existsSync(original))return;
  fs.mkdirSync(path.join(__dirname,'work'),{recursive:true});
  folder=fs.mkdtempSync(path.join(__dirname,'work/presentation-vm-'));
  const output=path.join(folder,'gpu.js');
  const code="from pathlib import Path; from presentation_adapter import adapt_presentation; p=Path('standalone/b/d045dd0637/wgpu_worker.js'); g=p.read_text().replace(\"'use strict';\",\"'use strict';\\nconst standalonePresentation=StandalonePerformance.presentationGuard();\",1).replace('const standalonePresentation=','const standalonePresentation = '); Path(__import__('sys').argv[1]).write_text(adapt_presentation(g))";
  const result=spawnSync(path.join(__dirname,'runtime/python.exe'),['-c',code,output],{cwd:__dirname,encoding:'utf8'});assert.equal(result.status,0,result.stderr);source=fs.readFileSync(output,'utf8');
});
after(()=>{if(folder){fs.unlinkSync(path.join(folder,'gpu.js'));fs.rmdirSync(folder)}});
function worker({synchronousFailure=false}={}){
  let settle,reject,draws=0,time=10;const messages=[];
  const pass={setPipeline(){},setScissorRect(){},setBlendConstant(){},setStencilReference(){},draw(){draws++}};
  const device={createRenderPipelineAsync:()=>{if(synchronousFailure)throw Error('driver threw synchronously');return new Promise((a,b)=>{settle=a;reject=b})}};
  const context={StandalonePresentation:require('./static-runtime/game-presentation.js'),StandalonePerformance:require('./static-runtime/game-performance.js'),
    performance:{now:()=>time},URLSearchParams,console,Atomics,SharedArrayBuffer,Int32Array,Uint32Array,Float32Array,Uint8Array,DataView,TextDecoder,AbortController,GPUTextureUsage:{RENDER_ATTACHMENT:16,TEXTURE_BINDING:4},
    setTimeout,clearTimeout,setInterval:()=>0,importScripts(){},fetch:async()=>({ok:true,status:200,text:async()=>'',json:async()=>({})}),
    GPUDevice:class{},BroadcastChannel:class{postMessage(v){messages.push(v)}close(){}},MessageChannel:class{constructor(){this.port1={onmessage:null};this.port2={postMessage:()=>queueMicrotask(()=>this.port1.onmessage?.())}}},
    self:{navigator:{hardwareConcurrency:2},location:{search:'?session=test'},addEventListener(){},postMessage(){}}};
  context.GPUDevice.prototype.createRenderPipelineAsync=()=>{};
  vm.createContext(context);vm.runInContext(source+`
const originalShaderProgramForTest=shaderProgram;
globalThis.workerTest={setup(d,p){device=d;pass=p;mem={buffer:new SharedArrayBuffer(4096)};refreshViews();ringW=0;
S.shader[0]=1;S.layout=2;S.topo=4;objs.set(1,{hash:'vertex'});objs.set(2,{slots:[],els:[]});
passInfo={rtInfo:[],dsFormat:null,width:64,height:64};passInfo.rtInfo.samples=1;
shaderSourcesReady=()=>true;shaderProgram=()=>({groupBindings:{},vid:false,iid:false,label:'test'});prepareDepthProxies=()=>{};ensurePass=()=>true;
pipelineDescFor=()=>({desc:{label:'test'},vbReq:[]});pipelineRecipe=()=>({test:true});recipeKey=()=> 'test';
u32[16]=32;u32[17]=6;u32[18]=0;u32[19]=3;u32[20]=1;Atomics.store(i32,1,64);
},consume(){return runCommands(64,96).then(t=>{Atomics.store(i32,1,t);return t})},tail(){return Atomics.load(i32,1)},draw(){return doDraw(18)},state(){return {skippedDraws,pendingSkips,pipelinesPending,waits:standalonePipelineWaits,health:standalonePresentationHealth.snapshot()}},
setupPresentation(d,c,ctx,texture){device=d;canvas=c;canvasCtx=ctx;canvasFormat='bgra8unorm';pass=null;getEncoder=()=>d.encoder();flush=()=>d.flush();objs.set(100,{tex:texture,desc:{size:{width:64,height:64},sampleCount:1}});standaloneBeginFrameScope()},
present(){drawCount+=400;return present(100)},invalidate(){standalonePresentationHealth.fault('validation','injected invalid source frame',{fatal:false})},presented(){return standaloneFramePresenter.snapshot()},
nullShader(){standalonePresentationHealth.beginFrame();return originalShaderProgramForTest({hash:'missing',program:null,stage:0})},
async unsupportedPrefetch(){standalonePresentationHealth.beginFrame();const sh={hash:'unused-unsupported',stage:2};shaderIndex={[sh.hash]:{ok:false}};shaderIndexP=Promise.resolve();await fetchShaderSource(sh);return {sh,health:standalonePresentationHealth.snapshot()}},
activateShader(sh){standalonePresentationHealth.beginFrame();originalShaderProgramForTest(sh);return standalonePresentationHealth.snapshot()},
missingCompute(){standalonePresentationHealth.beginFrame();S.shader[2]=3;objs.set(3,{hash:'untranslated-compute',stage:2});shaderProgram=()=>null;doDispatch(1,1,1)}};`,context);
  context.workerTest.setup(device,pass);return {api:context.workerTest,messages,advance:n=>time+=n,resolve:()=>settle({label:'test'}),reject:()=>reject(Error('driver rejected shader')),get draws(){return draws}};
}
test('actual adapted dispatcher awaits one pending pipeline without acknowledging or skipping its draw',async t=>{
  if(!source){t.skip('Pinned source assets not installed');return}
  const w=worker(),pending=w.api.consume();assert.equal(w.api.tail(),64);assert.equal(w.draws,0);assert.equal(w.api.state().pipelinesPending,1);
  w.resolve();assert.equal(await pending,96);assert.equal(w.draws,1);assert.equal(w.api.state().skippedDraws,0);assert.equal(w.api.state().pendingSkips,0);
  assert.equal(w.api.draw(),undefined);assert.equal(w.draws,2);assert.equal(w.api.state().waits,1);
});
test('actual adapted failed pipeline completes the command and marks the frame invalid rather than showing holes',async t=>{
  if(!source){t.skip('Pinned source assets not installed');return}
  const w=worker(),pending=w.api.consume();w.reject();assert.equal(await pending,96);assert.equal(w.draws,0);assert.equal(w.api.state().pipelinesPending,0);assert.equal(w.api.state().health.frameInvalid,true);assert.equal(w.api.state().skippedDraws,1);
});
test('synchronous pipeline creation exceptions settle pending counters and invalidate the frame',async t=>{
  if(!source){t.skip('Pinned source assets not installed');return}
  const w=worker({synchronousFailure:true});assert.equal(await w.api.consume(),96);assert.equal(w.draws,0);assert.equal(w.api.state().pipelinesPending,0);assert.equal(w.api.state().health.frameInvalid,true);
});
test('cached unavailable shaders invalidate every active frame and unsupported active compute is explicit',t=>{
  if(!source){t.skip('Pinned source assets not installed');return}
  const w=worker();for(let n=0;n<3;n++){assert.equal(w.api.nullShader(),null);assert.equal(w.api.state().health.frameInvalid,true)}
  assert.equal(w.api.state().health.epoch,3);w.api.missingCompute();assert.equal(w.api.state().health.fatal,true);assert.equal(w.api.state().health.lastFault.kind,'compute-shader');
});
test('unused unsupported shader prefetch is diagnostic without holding frames; active use reports its failure',async t=>{
  if(!source){t.skip('Pinned source assets not installed');return}
  const w=worker(),prefetched=await w.api.unsupportedPrefetch();assert.equal(prefetched.health.frameInvalid,false);assert.equal(prefetched.health.fatal,false);
  assert.equal(w.messages.find(m=>m.kind==='unsupported-shader').severity,'info');
  const active=w.api.activateShader(prefetched.sh);assert.equal(active.frameInvalid,true);assert.equal(active.fatal,true);assert.equal(active.lastFault.kind,'untranslated-shader');
});
test('actual adapted present path retains history and never dismisses loading on its 60-second timeout with rejected frames',async t=>{
  if(!source){t.skip('Pinned source assets not installed');return}
  const w=worker(),surface={color:'zero',createView(){return {texture:this}}},sourceTexture={color:'green',createView(){return {texture:this}}},canvas={width:64,height:64};let enc=null;
  const gpu={queue:{onSubmittedWorkDone:async()=>{}},pushErrorScope(){},popErrorScope:async()=>null,createBindGroupLayout:()=>({}),createShaderModule:()=>({}),createPipelineLayout:()=>({}),createRenderPipeline:()=>({}),createBindGroup:d=>({source:d.entries[0].resource.texture}),
    createTexture:()=>({color:'zero',createView(){return {texture:this}},destroy(){}}),
    encoder(){return enc||(enc={ops:[],beginRenderPass(d){let bg;const target=d.colorAttachments[0].view.texture;return {setPipeline(){},setBindGroup(_,g){bg=g},draw(){enc.ops.push(()=>target.color=bg.source.color)},end(){}}}})},
    flush(){for(const f of enc?.ops||[])f();enc=null}};
  w.api.setupPresentation(gpu,canvas,{configure(){surface.color='cleared'},getCurrentTexture:()=>surface},sourceTexture);
  await w.api.present();assert.equal(surface.color,'green');assert.equal(w.api.presented().published,1);
  sourceTexture.color='corrupt black';w.api.invalidate();w.advance(61000);await w.api.present();assert.equal(surface.color,'green');assert.equal(w.api.presented().published,1);
  assert.equal(w.messages.some(m=>m.world===true),false);assert.ok(w.api.presented().held>0);
});
