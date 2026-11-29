/* Complete-frame publishing for the pinned WebGPU command consumer. */
(function(root){
  'use strict';
  const message=error=>String(error?.message||error||'Unknown graphics error');
  async function deadline(promise,ms,label){
    let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out')),ms)})])}finally{clearTimeout(timer)}
  }
  function frameGate({strictSkippedDraws=false,stallMs=2000,now=()=>performance.now()}={}){
    let skips=0,errors=0,pendingSkips=0,held=0,published=0,blockedAt=null,lastReason='',unclassified=0;
    function assess(sample,health={}){
      const delta=(value,old)=>Math.max(0,value>=old?value-old:value);
      const missing=delta(sample.skipped||0,skips),pending=delta(sample.pendingSkipped||0,pendingSkips),invalid=delta(sample.errors||0,errors);
      skips=sample.skipped||0;pendingSkips=sample.pendingSkipped||0;errors=sample.errors||0;
      unclassified=Math.max(0,missing-pending);
      const reason=health.fatal?'device-unavailable':health.frameInvalid?'gpu-error':!sample.sourceValid?'missing-backbuffer':pending?'pending-draw':invalid?'validation-error':strictSkippedDraws&&unclassified?'skipped-draw':'';
      if(reason){reject(reason);return false}return true;
    }
    function reject(reason){held++;lastReason=reason;if(blockedAt===null)blockedAt=now()}
    function committed(){published++;blockedAt=null;lastReason=''}
    function snapshot(){return {held,published,reason:lastReason,blockedMs:blockedAt===null?0:Math.max(0,now()-blockedAt),stalled:blockedAt!==null&&now()-blockedAt>=stallMs,unclassifiedSkippedDraws:unclassified}}
    return {assess,reject,committed,snapshot};
  }
  const BLIT=`struct Out { @builtin(position) position:vec4f, @location(0) uv:vec2f };
@group(0) @binding(0) var src:texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i:u32)->Out {
  var p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));var o:Out;
  o.position=vec4f(p[i],0,1);o.uv=vec2f(p[i].x*.5+.5,.5-p[i].y*.5);return o;
}
@fragment fn fs(o:Out)->@location(0) vec4f {
  let d=textureDimensions(src);let p=clamp(vec2i(o.uv*vec2f(d)),vec2i(0),vec2i(d)-vec2i(1));return textureLoad(src,p,0);
}`;
  function createPresenter({device,canvas,context,format,encoder,flush,health,notify=()=>{},onCommit=()=>{},strictSkippedDraws=false,now=()=>performance.now(),scopeTimeoutMs=30000,maxHistoryBytes=32*1048576,textureUsage=root.GPUTextureUsage}={}){
    const gate=frameGate({strictSkippedDraws,now});
    let front=null,back=null,pipeline=null,layout=null,scopeOpen=false,configured=false,lastNotification='',injected=null;
    const supportsScopes=typeof device.pushErrorScope==='function'&&typeof device.popErrorScope==='function';
    const groups=new WeakMap();
    function fault(kind,error,fatal=false){health?.fault(kind,message(error),{fatal});notify({source:'presentation',kind,severity:'error',message:message(error),...(fatal?{recovery:'reload'}:{}),presentation:snapshot()})}
    function snapshot(){return {...gate.snapshot(),historyBytes:(front?.bytes||0)+(back?.bytes||0),hasHistory:!!front,width:front?.width||0,height:front?.height||0}}
    function report(){const s=snapshot(),kind=s.stalled?'frame-stalled':s.reason?'frame-held':'frame-restored',key=kind+'|'+s.reason;if(key!==lastNotification){lastNotification=key;notify({source:'presentation',kind,severity:s.stalled?'error':'info',message:s.stalled?'The previous complete frame is being retained because graphics work is failing.':s.reason?'Retaining the previous complete frame.':'Complete frame publishing resumed.',presentation:s})}}
    function beginFrame(){
      health?.beginFrame();
      if(supportsScopes&&!scopeOpen&&!health?.snapshot().fatal){device.pushErrorScope('out-of-memory');device.pushErrorScope('validation');scopeOpen=true}
    }
    async function finishScope(){
      if(!scopeOpen)return true;scopeOpen=false;
      try{
        const validation=device.popErrorScope(),oom=device.popErrorScope();
        const results=await deadline(Promise.all([validation,oom]),scopeTimeoutMs,'GPU validation');
        if(results[0])fault('validation',results[0]);if(results[1])fault('oom',results[1],true);
        return !results[0]&&!results[1];
      }catch(error){fault('gpu-validation-failed',error,true);return false}
    }
    function initBlit(){
      if(pipeline)return;
      layout=device.createBindGroupLayout({entries:[{binding:0,visibility:2,texture:{sampleType:'unfilterable-float',viewDimension:'2d',multisampled:false}}]});
      const module=device.createShaderModule({code:BLIT,label:'Standalone complete-frame blit'});
      pipeline=device.createRenderPipeline({label:'Standalone complete-frame blit',layout:device.createPipelineLayout({bindGroupLayouts:[layout]}),vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format}]}});
    }
    function slot(width,height){
      if(width*height*8>maxHistoryBytes)throw Error('Presentation history exceeds its '+Math.round(maxHistoryBytes/1048576)+' MiB budget; choose a smaller render resolution.');
      if(back&&(back.width!==width||back.height!==height)){back.texture.destroy();back=null}
      if(!back){const texture=device.createTexture({label:'Standalone candidate frame',size:{width,height},format,usage:textureUsage.RENDER_ATTACHMENT|textureUsage.TEXTURE_BINDING});back={texture,width,height,bytes:width*height*4,bg:null}}
      return back;
    }
    function group(source){
      initBlit();let bg=groups.get(source);if(!bg){bg=device.createBindGroup({layout,entries:[{binding:0,resource:source.createView({dimension:'2d',baseMipLevel:0,mipLevelCount:1})}]});groups.set(source,bg)}return bg;
    }
    function draw(source,target,prepared){
      const bg=prepared||group(source);
      const pass=encoder().beginRenderPass({label:'Standalone complete frame',colorAttachments:[{view:target.createView(),loadOp:'clear',storeOp:'store',clearValue:{r:0,g:0,b:0,a:1}}]});
      pass.setPipeline(pipeline);pass.setBindGroup(0,bg);pass.draw(3);pass.end();
    }
    async function publish(slot,recovery=false){
      // All deterministic resource setup is validated before touching the
      // browser canvas, whose backing image configure()/resize can clear.
      if(supportsScopes){device.pushErrorScope('out-of-memory');device.pushErrorScope('validation');scopeOpen=true}
      const prepared=group(slot.texture);encoder();
      if(!await finishScope())return false;
      const resize=!configured||canvas.width!==slot.width||canvas.height!==slot.height;
      if(resize&&device.queue?.onSubmittedWorkDone)await deadline(device.queue.onSubmittedWorkDone(),scopeTimeoutMs,'Preparing resized frame');
      if(health?.snapshot().fatal)return false;
      if(supportsScopes){device.pushErrorScope('out-of-memory');device.pushErrorScope('validation');scopeOpen=true}
      if(resize){canvas.width=slot.width;canvas.height=slot.height;context.configure({device,format,alphaMode:'opaque'});configured=true}
      draw(slot.texture,context.getCurrentTexture(),prepared);flush(recovery?'restore-history':'publish');
      const valid=await finishScope(),state=health?.snapshot();
      return valid&&!state?.fatal&&(recovery||!state?.frameInvalid);
    }
    async function restore(){
      if(!front||health?.snapshot().fatal)return false;
      try{return await publish(front,true)}catch(error){fault('history-restore-failed',error);await finishScope();return false}
    }
    async function present(sample){
      let accepted=false,candidate=null;
      try{
        const sourceValid=!!sample.source&&Number.isInteger(sample.width)&&Number.isInteger(sample.height)&&sample.width>0&&sample.height>0&&(sample.sampleCount||1)===1;
        accepted=gate.assess({...sample,sourceValid},health?.snapshot());
        if(injected){gate.reject(injected);accepted=false;notify({source:'presentation',kind:'diagnostic-applied',severity:'info',message:'One candidate frame was withheld for a retention test.',diagnostic:injected,presentation:snapshot()});injected=null}
        if(accepted){candidate=slot(sample.width,sample.height);draw(sample.source,candidate.texture)}
        // Scene work is submitted even when the visible candidate is rejected:
        // engine fences/readbacks must continue so a recoverable frame can arrive.
        flush('candidate');
        const valid=await finishScope();
        if(accepted&&valid&&!health?.snapshot().fatal&&!health?.snapshot().frameInvalid){
          if(await publish(candidate)){
            const old=front;front=candidate;back=old;gate.committed();health?.recovered();
            try{onCommit({texture:front.texture,width:front.width,height:front.height,sequence:gate.snapshot().published,time:now()})}catch{} // Optional diagnostics cannot fail presentation.
          }else {gate.reject('canvas-validation-error');await restore()}
        }else {if(accepted)gate.reject('gpu-error');if(front&&(canvas.width!==front.width||canvas.height!==front.height))await restore()}
      }catch(error){gate.reject('presentation-failed');fault('presentation-failed',error);try{flush('failed-candidate')}catch{}await finishScope();await restore()}
      finally{report();beginFrame()}
      return snapshot();
    }
    function inject(command){if(['hold-next-frame','simulate-missing-pipeline','simulate-validation-error'].includes(command)){injected=command;return true}return false}
    function waiting(){lastNotification='';notify({source:'presentation',kind:'pipeline-wait',severity:'info',message:'Compiling a shader before executing its draw; retaining the previous complete image.',presentation:snapshot()})}
    function destroy(){for(const s of [front,back])s?.texture.destroy();front=back=null}
    return {present,beginFrame,snapshot,inject,waiting,destroy};
  }
  async function fetchRetry(fetcher,url,init={},options={}){
    const attempts=options.attempts||3,timeoutMs=options.timeoutMs||10000;
    let last;
    for(let attempt=0;attempt<attempts;attempt++){
      const control=new AbortController();let response;
      const timer=setTimeout(()=>control.abort(),timeoutMs);
      try{
        // Bound both phases even when a mock/custom fetcher ignores abort.
        // Reading the body inside this retry makes a truncated or stalled body
        // retryable; returning response headers alone cannot provide that.
        return await deadline((async()=>{
          response=await fetcher.call(root,url,{...init,signal:control.signal});
          if(!response.ok){const error=Error('Shader asset HTTP '+response.status+': '+url);if(response.status<500&&![408,429].includes(response.status))error.permanent=true;throw error}
          if(!options.read)return response;
          if(!['text','arrayBuffer'].includes(options.read))throw Object.assign(Error('Unsupported shader response reader'),{permanent:true});
          return await response[options.read]();
        })(),timeoutMs,'Shader asset '+url);
      }catch(error){
        control.abort();
        // cancel() may reject for a reader already locked by text/arrayBuffer.
        // Abort still cancels the fetch body; never await cancellation itself.
        try{Promise.resolve(response?.body?.cancel()).catch(()=>{})}catch{}
        last=error;if(error.permanent||attempt===attempts-1)throw error;
      }
      finally{clearTimeout(timer)}
      await new Promise(resolve=>setTimeout(resolve,Math.min(1000,100*2**attempt)));
    }
    throw last;
  }
  const api={frameGate,createPresenter,deadline,fetchRetry,BLIT};if(typeof module==='object'&&module.exports)module.exports=api;else root.StandalonePresentation=api;
})(globalThis);
