/* Opt-in published-image evidence. Measurements never decide whether to publish. */
(function(root){
  'use strict';
  const WIDTH=32,HEIGHT=18,BYTES=WIDTH*HEIGHT*4;
  const SHADER=`@group(0) @binding(0) var image:texture_2d<f32>;
@group(0) @binding(1) var<storage,read_write> pixels:array<u32>;
@compute @workgroup_size(8,6) fn main(@builtin(global_invocation_id) id:vec3u){
 if(id.x>=32u||id.y>=18u){return;}
 let d=textureDimensions(image);
 let p=vec2u(min((id.x*2u+1u)*d.x/64u,d.x-1u),min((id.y*2u+1u)*d.y/36u,d.y-1u));
 pixels[id.y*32u+id.x]=pack4x8unorm(textureLoad(image,vec2i(p),0));
}`;
  const errorMessage=error=>String(error?.message||error||'Frame capture failed').slice(0,500);
  function statistics(rgba,{nearBlackChannel=8,nearBlackFraction=0.98,nearBlackMean=8}={}){
    if(!(rgba instanceof Uint8Array)||rgba.length!==BYTES)throw RangeError('A 32 by 18 RGBA8 sample is required');
    let brightness=0,maxChannel=0,nearBlack=0,hash=2166136261;
    for(let i=0;i<rgba.length;i+=4){
      const r=rgba[i],g=rgba[i+1],b=rgba[i+2];brightness+=0.2126*r+0.7152*g+0.0722*b;
      maxChannel=Math.max(maxChannel,r,g,b);if(Math.max(r,g,b)<=nearBlackChannel)nearBlack++;
      for(let j=0;j<4;j++){hash^=rgba[i+j];hash=Math.imul(hash,16777619)}
    }
    brightness/=WIDTH*HEIGHT;const fraction=nearBlack/(WIDTH*HEIGHT);
    return {brightness,maxChannel,nearBlackFraction:fraction,isNearBlack:fraction>=nearBlackFraction&&brightness<=nearBlackMean,rgbaHash:(hash>>>0).toString(16).padStart(8,'0')};
  }
  function base64(bytes){let text='';for(const byte of bytes)text+=String.fromCharCode(byte);return root.btoa(text)}
  function withTimeout(promise,ms,setTimer=root.setTimeout,clearTimer=root.clearTimeout){
    let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimer(()=>reject(Error('GPU sample readback timed out')),ms)})]).finally(()=>clearTimer(timer));
  }
  function createProbe({device,maxInFlight=3,timeoutMs=5000,bufferUsage=root.GPUBufferUsage,mapMode=root.GPUMapMode}={}){
    maxInFlight=Math.max(1,Math.min(3,Math.floor(maxInFlight)||3));
    let pipeline=null,layout=null,destroyed=false;const slots=[];
    function allocate(){
      if(!pipeline){
        layout=device.createBindGroupLayout({entries:[{binding:0,visibility:4,texture:{sampleType:'unfilterable-float',viewDimension:'2d'}},{binding:1,visibility:4,buffer:{type:'storage'}}]});
        pipeline=device.createComputePipeline({label:'Published frame evidence',layout:device.createPipelineLayout({bindGroupLayouts:[layout]}),compute:{module:device.createShaderModule({code:SHADER}),entryPoint:'main'}});
      }
      const slot={busy:false,groups:new WeakMap(),storage:device.createBuffer({size:BYTES,usage:bufferUsage.STORAGE|bufferUsage.COPY_SRC}),readback:null};
      try{slot.readback=device.createBuffer({size:BYTES,usage:bufferUsage.COPY_DST|bufferUsage.MAP_READ})}catch(error){slot.storage.destroy();throw error}
      slots.push(slot);return slot;
    }
    function discard(slot){slot.storage.destroy();slot.readback.destroy();const index=slots.indexOf(slot);if(index>=0)slots.splice(index,1)}
    function capture({texture}){
      if(destroyed)throw Error('The frame probe is closed');
      let slot=slots.find(s=>!s.busy);if(!slot&&slots.length>=maxInFlight)return null;
      const scoped=typeof device.pushErrorScope==='function',scopes=[];let failure;
      if(scoped){device.pushErrorScope('out-of-memory');device.pushErrorScope('validation')}
      try{
        slot||=allocate();slot.busy=true;
        let group=slot.groups.get(texture);if(!group){group=device.createBindGroup({layout,entries:[{binding:0,resource:texture.createView({dimension:'2d',baseMipLevel:0,mipLevelCount:1})},{binding:1,resource:{buffer:slot.storage}}]});slot.groups.set(texture,group)}
        const encoder=device.createCommandEncoder({label:'Published frame measurement'}),pass=encoder.beginComputePass();
        pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.dispatchWorkgroups(4,3);pass.end();
        encoder.copyBufferToBuffer(slot.storage,0,slot.readback,0,BYTES);device.queue.submit([encoder.finish()]);
      }catch(error){failure=error}
      finally{if(scoped){scopes.push(device.popErrorScope(),device.popErrorScope())}}
      const work=(async()=>{
        if(failure){await Promise.all(scopes);throw failure}
        // Scopes are closed above before control returns to the presenter.
        const mapped=slot.readback.mapAsync(mapMode.READ);const errors=await Promise.all([Promise.all(scopes),mapped]);
        const error=errors[0].find(Boolean);if(error)throw error;
        return new Uint8Array(slot.readback.getMappedRange()).slice(0,BYTES);
      })();
      return withTimeout(work,timeoutMs).then(bytes=>{slot.readback.unmap();slot.busy=false;return bytes},error=>{if(slot)discard(slot);throw error});
    }
    function destroy(){destroyed=true;for(const slot of slots.splice(0)){slot.storage.destroy();slot.readback.destroy()}pipeline=layout=null}
    return {capture,destroy,snapshot:()=>({slots:slots.length,inFlight:slots.filter(s=>s.busy).length,bytes:slots.length*BYTES*2,maxInFlight})};
  }
  function createRunAnalyzer(){
    const runs=[];let run=null,previous=null,missing=0,closed=0,fullySampled=0;
    function push(row){
      if(row.missingBefore){missing+=row.missingBefore;if(run)run.missingSamples+=row.missingBefore}
      if(row.status!=='sampled'){missing++;if(run)run.missingSamples++;return}
      if(row.isNearBlack){
        if(!run)run={firstSequence:row.sequence,lastSequence:row.sequence,startMs:row.timeMs,lastBlackMs:row.timeMs,blackSamples:0,missingSamples:missing,precededByNonBlack:!!previous&&!previous.isNearBlack,precedingSequence:previous?.sequence??null};
        run.blackSamples++;run.lastSequence=row.sequence;run.lastBlackMs=row.timeMs;
      }else if(run){
        runs.push({...run,endMs:row.timeMs,durationMs:row.timeMs-run.startMs,followingSequence:row.sequence,followedByNonBlack:true,coverageComplete:run.missingSamples===0});
        if(run.precededByNonBlack){closed++;if(run.missingSamples===0)fullySampled++}run=null;
      }
      previous=row;missing=0;
    }
    function snapshot(){return runs.concat(run?[{...run,endMs:null,durationMs:run.lastBlackMs-run.startMs,followingSequence:null,followedByNonBlack:false,coverageComplete:run.missingSamples===0}]:[])}
    return {push,snapshot,counts:()=>({blackTransitions:closed,fullySampledBlackTransitions:fullySampled})};
  }
  function analyzeRuns(records){
    const analysis=createRunAnalyzer();for(const row of records)analysis.push(row);return analysis.snapshot();
  }
  function createRecorder({getDevice,notify=()=>{},now=()=>performance.now(),wallNow=()=>Date.now(),makeProbe=createProbe,maxRecords=20000,maxDurationMs=300000,maxThumbnails=600,setTimer=root.setTimeout,clearTimer=root.clearTimeout}={}){
    const pending=new Set();let probe=null,active=false,stopping=false,rows=[],began=0,startedAt=null,endedAt=null,reason='',timer=null,thumbnails=0,lastThumbnail=-Infinity,previousNearBlack=null,generation=0;
    let totals={published:0,sampled:0,dropped:0,failed:0,pending:0,nearBlack:0},lastError='',lastSequence=null,sequenceGaps=0,runAnalysis=createRunAnalyzer(),analyzed=0;
    const safeNotify=event=>{try{notify({source:'gpu-capture',...event})}catch{}};
    function summary(){
      while(analyzed<rows.length&&rows[analyzed].status!=='pending')runAnalysis.push(rows[analyzed++]);
      return {active,stopping,startedAt,endedAt,elapsedMs:startedAt===null?0:Math.max(0,(endedAt===null?now():endedAt)-began),stopReason:reason,...totals,sequenceGaps,coverageComplete:totals.sampled===totals.published&&sequenceGaps===0,sampleCoveragePercent:totals.published?100*totals.sampled/totals.published:0,...runAnalysis.counts(),retained:rows.length,thumbnails,lastError,maxRecords,maxDurationMs,maxInFlight:3,maxGpuBufferBytes:BYTES*2*3,maxThumbnails};
    }
    function status(){const value=summary();safeNotify({kind:'capture-status',status:value});return value}
    function report(){return {schema:1,method:{source:'Validated published GPU history image',width:WIDTH,height:HEIGHT,sampling:'One nearest texel at the centre of each grid cell',timestamps:'Frame timeMs is the monotonic published-frame callback time relative to recording start. readbackMs records asynchronous sampling latency. Recording duration ends when Stop is requested.',brightness:'Mean Rec.709 weighted RGB, 0 to 255; no gamma correction',nearBlackChannel:8,nearBlackFraction:0.98,nearBlackMean:8,classification:'Evidence only. Intentional fades, menus and dark scenes can produce the same values.',coverage:'Every published-frame callback during recording gets a record. Dropped, failed, pending and skipped publication sequences are explicit. Browser compositor, CSS and display failures are outside this GPU probe.',thumbnailEncoding:'Base64 32 by 18 RGBA8; periodic and transition samples, bounded separately.'},summary:summary(),blackRuns:analyzeRuns(rows),records:rows.map(row=>({...row}))}}
    async function stop(stopReason='manual'){
      if(stopping){await Promise.allSettled([...pending]);return report()}
      active=false;stopping=true;endedAt=now();reason=stopReason;if(timer!==null){clearTimer(timer);timer=null}status();
      await Promise.allSettled([...pending]);probe?.destroy();probe=null;stopping=false;const value=report();safeNotify({kind:'capture-report',report:value});status();return value;
    }
    function start(){
      if(stopping)return status();if(active)return status();generation++;probe?.destroy();probe=null;rows=[];began=now();startedAt=new Date(wallNow()).toISOString();endedAt=null;reason='';active=true;thumbnails=0;lastThumbnail=-Infinity;previousNearBlack=null;lastError='';lastSequence=null;sequenceGaps=0;
      runAnalysis=createRunAnalyzer();analyzed=0;totals={published:0,sampled:0,dropped:0,failed:0,pending:0,nearBlack:0};timer=setTimer(()=>{void stop('time-limit')},maxDurationMs);return status();
    }
    function committed(sample){
      if(!active)return false;
      if(rows.length>=maxRecords||now()-began>=maxDurationMs){void stop(rows.length>=maxRecords?'frame-limit':'time-limit');return false}
      const gap=lastSequence!==null?Math.max(0,sample.sequence-lastSequence-1):0;
      const row={sequence:sample.sequence,timeMs:sample.time-began,width:sample.width,height:sample.height,status:'pending',...(gap?{missingBefore:gap}:{})};rows.push(row);totals.published++;
      sequenceGaps+=gap;lastSequence=sample.sequence;
      let work;
      try{probe||=makeProbe({device:getDevice()});work=probe.capture(sample)}catch(error){lastError=errorMessage(error);row.status='failed';row.error=lastError;totals.failed++;safeNotify({kind:'capture-frame',record:{...row},status:summary()});return false}
      if(!work){row.status='dropped';row.reason='readback-backpressure';totals.dropped++;safeNotify({kind:'capture-frame',record:{...row},status:summary()});return false}
      totals.pending++;const version=generation;
      const completion=Promise.resolve(work).then(rgba=>{
        if(version!==generation)return;const measured=statistics(rgba);
        if(thumbnails<maxThumbnails&&(row.timeMs-lastThumbnail>=1000||previousNearBlack!==measured.isNearBlack)){
          row.rgbaBase64=base64(rgba);thumbnails++;lastThumbnail=row.timeMs;
        }
        previousNearBlack=measured.isNearBlack;Object.assign(row,measured,{status:'sampled',readbackMs:Math.max(0,now()-began-row.timeMs)});totals.sampled++;if(row.isNearBlack)totals.nearBlack++;
      },error=>{if(version!==generation)return;row.status='failed';row.error=lastError=errorMessage(error);totals.failed++}).catch(error=>{row.status='failed';row.error=lastError=errorMessage(error);totals.failed++}).finally(()=>{
        pending.delete(completion);totals.pending--;safeNotify({kind:'capture-frame',record:{...row},status:summary()});
      });
      pending.add(completion);return true;
    }
    function command(data){
      if(data?.source!=='page')return;
      if(data.command==='start')start();else if(data.command==='stop')void stop();else if(data.command==='report')safeNotify({kind:'capture-report',report:report()});else if(data.command==='status')status();
    }
    return {start,stop,committed,command,status,report};
  }
  const api={WIDTH,HEIGHT,BYTES,SHADER,statistics,analyzeRuns,createProbe,createRecorder};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.StandaloneFrameCapture=api;
})(globalThis);
