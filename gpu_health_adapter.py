"""Pinned-source lifecycle fixes; apply after memory_workers and before presentation."""
from runtime_adapters import once


def adapt_gpu_health(gpu):
    gpu = "if(typeof importScripts==='function')importScripts('/gpu-health.js');else globalThis.StandaloneGPUHealth=require('../gpu-health.js');\n" + gpu
    marker = "const RING_DATA = 64;"
    gpu = once(gpu, marker, """
const standaloneBrowserGPU = typeof self!=='undefined'&&!!self.location;
const standaloneHealthChannel = standaloneBrowserGPU ? new BroadcastChannel('game-health-' + new URLSearchParams(self.location.search).get('session')) : null;
const standaloneGpuHealth = StandaloneGPUHealth.createHealth({report:(event)=>{if(standaloneHealthChannel)standaloneHealthChannel.postMessage(event)}});
if(standaloneHealthChannel)standaloneHealthChannel.onmessage=event=>{const data=event.data;if(data?.source!=='gpu'&&data?.fatal===true)standaloneGpuHealth.fault('upstream-'+(data.source||'runtime'),data.message||'A required game resource failed.',{fatal:true})};
async function drainFailedRing(){
  for(;;){
    refreshViews();Atomics.store(i32,ringW+2,2);
    const head=Atomics.load(i32,ringW);Atomics.store(i32,ringW+1,head);Atomics.notify(i32,ringW+1);
    const r=typeof Atomics.waitAsync==='function'?Atomics.waitAsync(i32,ringW,head,100):null;
    if(r?.async)await r.value;else await new Promise(resolve=>setTimeout(resolve,20));
  }
}
if(standaloneBrowserGPU&&new URLSearchParams(self.location.search).get('diagnostics')==='1'){
  const channel=new BroadcastChannel('game-diagnostics-'+new URLSearchParams(self.location.search).get('session'));
  channel.onmessage=event=>{
    const command=event.data?.command;
    if(!['simulate-device-loss','invalidate-next-frame','simulate-gpu-validation'].includes(command))return;
    if(!device){standaloneGpuHealth.fault('diagnostic-not-ready','Graphics is still initializing.',{severity:'warn'});return}
    standaloneGpuHealth.acknowledge(command);
    if(command==='simulate-device-loss')device.destroy();
    else if(command==='invalidate-next-frame')standaloneGpuHealth.fault('diagnostic-frame','Injected incomplete frame; waiting for the next complete frame.');
    else {
      const temporary=device.createBuffer({size:4,usage:GPUBufferUsage.COPY_DST});
      try{device.queue.writeBuffer(temporary,1,new Uint8Array(4))}catch(error){standaloneGpuHealth.fault('diagnostic-validation',error)}finally{temporary.destroy()}
    }
  };
}
""" + marker)
    gpu = once(gpu, "function refreshViews() {\n\tif (memBuffer === mem.buffer) return;\n\tmemBuffer = mem.buffer;", "function refreshViews(requiredEnd=0) {\n\tconst current=StandaloneGPUHealth.freshMemory(mem,requiredEnd);\n\tif (memBuffer === current) return;\n\tmemBuffer = current;")
    gpu = once(gpu, "\t\terrorCount++;", "\t\tconst outOfMemory=ev.error?.constructor?.name==='GPUOutOfMemoryError'||ev.error?.name==='GPUOutOfMemoryError';\n\t\tstandaloneGpuHealth.fault(outOfMemory?'gpu-oom':'gpu-validation',ev.error,{fatal:outOfMemory});\n\t\terrorCount++;")
    gpu = once(gpu, "\tdevice.lost.then((info) => {", "\tdevice.lost.then((info) => {\n\t\tstandaloneGpuHealth.fault('device-lost',info.reason+': '+info.message,{fatal:true});")
    gpu = once(gpu, "\tconst tex = device.createTexture(desc);", "\tStandaloneGPUHealth.validateTexture(desc,device.limits,device.features);\n\tconst tex = device.createTexture(desc);")
    gpu = once(gpu, "\t\to.bytes = Math.max(4, (size + 3) & ~3);", "\t\to.bytes = Math.max(4, Math.ceil(size / 4) * 4);\n\t\tif(!Number.isSafeInteger(o.bytes)||o.bytes>device.limits.maxBufferSize)throw RangeError('Buffer exceeds this GPU device limit');")
    start = gpu.index('function uploadBuffer(id, offset, size, dataOff, noOverwrite) {')
    end = gpu.index('function uploadTexture(', start)
    if end <= start:
        raise ValueError('Pinned uploadBuffer function boundary changed')
    gpu = gpu[:start] + """let standaloneBytePatchPipeline=null;
function patchBufferWord(object,offset,size,dataOff){
  endPass();
  if(!standaloneBytePatchPipeline){
    const module=device.createShaderModule({label:'partial-buffer-word',code:StandaloneGPUHealth.wordPatchShader});
    standaloneBytePatchPipeline=device.createComputePipeline({label:'partial-buffer-word',layout:'auto',compute:{module,entryPoint:'main'}});
  }
  const temporary=device.createBuffer({size:12,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});
  const patch=StandaloneGPUHealth.patchWords(u8,dataOff,offset%4,size);
  device.queue.writeBuffer(temporary,4,patch);
  const aligned=object.base+Math.floor(offset/4)*4,enc=getEncoder();
  enc.copyBufferToBuffer(object.gpu,aligned,temporary,0,4);
  const compute=enc.beginComputePass();compute.setPipeline(standaloneBytePatchPipeline);
  compute.setBindGroup(0,device.createBindGroup({layout:standaloneBytePatchPipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:temporary}}]}));
  compute.dispatchWorkgroups(1);compute.end();
  enc.copyBufferToBuffer(temporary,0,object.gpu,aligned,4);
  usedInEncoder.add(object);relocOld.push(temporary);
}
function uploadBuffer(id,offset,size,dataOff,noOverwrite){
  const o=objs.get(id);if(!o)return;
  const plan=StandaloneGPUHealth.planUpload(offset,size,o.size);
  if(o.shadow){if(offset+size>o.shadow.length)throw RangeError('Constant buffer upload exceeds its shadow');o.shadow.set(u8.subarray(dataOff,dataOff+size),offset);o.version++}
  if(debugDraw&&o.gpu&&!o.shadow){if(!o.dbg)o.dbg=new Uint8Array(o.size);o.dbg.set(u8.subarray(dataOff,dataOff+size),offset)}
  if(o.gpu){
    if(!noOverwrite&&usedInEncoder.has(o))flush('buffer upload');
    for(const part of plan){
      if(part.kind==='direct'){device.queue.writeBuffer(o.gpu,o.base+part.offset,u8,dataOff+part.source,part.size);gpuWrites++;hangCur.bufB+=part.size}
      else if(part.kind==='padded'){const tail=new Uint8Array(4);tail.set(u8.subarray(dataOff+part.source,dataOff+part.source+part.size));device.queue.writeBuffer(o.gpu,o.base+part.offset,tail)}
      else patchBufferWord(o,part.offset,part.size,dataOff+part.source);
    }
  }
}

""" + gpu[end:]
    gpu = once(gpu, "\tif (!t || t.kind !== 'texture') return null;", "\tif (!t || t.kind !== 'texture') {standaloneGpuHealth.fault('missing-texture','A bound shader view references a missing texture.');return null;}")
    gpu = once(gpu, "\t\t\tconst srv = id ? objs.get(id) : null;\n\t\t\tlet v = null;", "\t\t\tconst srv = id ? objs.get(id) : null;\n\t\t\tif(id&&!srv)standaloneGpuHealth.fault('missing-srv','A bound shader-resource view has been destroyed.');\n\t\t\tlet v = null;")
    gpu = once(gpu, "catch (e) { logOnce('srvview' + srv.res, 'SRV view failed: ' + e.message); return null; }", "catch (e) { standaloneGpuHealth.fault('texture-view',e);logOnce('srvview' + srv.res, 'SRV view failed: ' + e.message); return null; }")
    gpu = once(gpu, "catch (e) { logOnce('uavview' + prog.label, 'UAV view failed: ' + e.message); return null; }", "catch (e) { standaloneGpuHealth.fault('storage-view',e);logOnce('uavview' + prog.label, 'UAV view failed: ' + e.message); return null; }")
    gpu = once(gpu, "\t\tif (!o || !o.gpu) {\t\t// unbound vertex slot: D3D reads zeros", "\t\tif (!o || !o.gpu) {\t\t// unbound vertex slot: D3D reads zeros\n\t\t\tif(vb.buf)standaloneGpuHealth.fault('missing-vertex-buffer','A bound vertex buffer has been destroyed.');")
    gpu = once(gpu, "if (!scratchBuf || scratchBuf.size < size) scratchBuf = device.createBuffer({ size: Math.max(size, 1 << 16), usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });", "if (!scratchBuf || scratchBuf.size < size) {if(scratchBuf)relocOld.push(scratchBuf);scratchBuf=device.createBuffer({size:Math.max(size,1<<16),usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST})}")
    gpu = once(gpu, "if (!zeroSrc || zeroSrc.size < need) zeroSrc = device.createBuffer({ size: Math.max(need, 1 << 20), usage: GPUBufferUsage.COPY_SRC });", "if (!zeroSrc || zeroSrc.size < need) {if(zeroSrc)relocOld.push(zeroSrc);zeroSrc=device.createBuffer({size:Math.max(need,1<<20),usage:GPUBufferUsage.COPY_SRC})}")
    gpu = once(gpu, "if (R.jetTex) { R.jetTex.destroy(); R.cloudTex.destroy(); }", "if (R.jetTex) { flush('effect targets resize');R.jetTex.destroy(); R.cloudTex.destroy(); }")
    marker = 'function copyRegion(dstId, dstSub, dx, dy, dz, srcId, srcSub, hasBox, l, t, f, r, b, bk) {'
    gpu = once(gpu, marker, """let standaloneByteCopyPipeline=null;
function copyBufferBytes(source,sourceOffset,destination,destinationOffset,size){
  if(!Number.isSafeInteger(size)||size<0||sourceOffset<0||destinationOffset<0||sourceOffset+size>source.size||destinationOffset+size>destination.size)throw RangeError('Buffer copy exceeds its resource');
  if(!size)return;
  const sa=source.base+sourceOffset,da=destination.base+destinationOffset;
  const overlap=source.gpu===destination.gpu&&sa<da+size&&da<sa+size;if(overlap&&sa===da)return;
  if(!overlap&&!(sa%4)&&!(da%4)&&(!(size%4)||(sourceOffset+size===source.size&&destinationOffset+size===destination.size))){getEncoder().copyBufferToBuffer(source.gpu,sa,destination.gpu,da,Math.ceil(size/4)*4);return}
  if(!standaloneByteCopyPipeline){const module=device.createShaderModule({label:'partial-buffer-copy',code:StandaloneGPUHealth.byteCopyShader});standaloneByteCopyPipeline=device.createComputePipeline({label:'partial-buffer-copy',layout:'auto',compute:{module,entryPoint:'main'}})}
  for(let cursor=0;cursor<size;cursor+=1048576){
    const count=Math.min(1048576,size-cursor),at=overlap&&da>sa?size-cursor-count:cursor,so=sourceOffset+at,de=destinationOffset+at;
    const sourceBytes=Math.ceil((so%4+count)/4)*4,destinationBytes=Math.ceil((de%4+count)/4)*4,destinationBase=16+sourceBytes;
    const temporary=device.createBuffer({size:destinationBase+destinationBytes,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
    device.queue.writeBuffer(temporary,0,new Uint32Array([so%4,de%4,count,destinationBase/4]));
    const enc=getEncoder();enc.copyBufferToBuffer(source.gpu,source.base+Math.floor(so/4)*4,temporary,16,sourceBytes);
    enc.copyBufferToBuffer(destination.gpu,destination.base+Math.floor(de/4)*4,temporary,destinationBase,destinationBytes);
    const compute=enc.beginComputePass();compute.setPipeline(standaloneByteCopyPipeline);compute.setBindGroup(0,device.createBindGroup({layout:standaloneByteCopyPipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:temporary}}]}));compute.dispatchWorkgroups(Math.ceil((destinationBytes/4)/64));compute.end();
    enc.copyBufferToBuffer(temporary,destinationBase,destination.gpu,destination.base+Math.floor(de/4)*4,destinationBytes);relocOld.push(temporary);
  }
}
""" + marker)
    gpu = once(gpu, "getEncoder().copyBufferToBuffer(s.gpu, s.base + (hasBox ? l : 0), d.gpu, d.base + dx, size & ~3);", "copyBufferBytes(s,hasBox?l:0,d,dx,size);")
    gpu = once(gpu, "catch (e) { logOnce('copyfail', 'copyTextureToTexture failed: ' + e.message); }", "catch (e) { standaloneGpuHealth.fault('texture-copy',e);logOnce('copyfail', 'copyTextureToTexture failed: ' + e.message); }")
    gpu = once(gpu, "catch (e) { logOnce('copyfail2', 'copyTextureToTexture (resource) failed: ' + e.message); }", "catch (e) { standaloneGpuHealth.fault('texture-copy',e);logOnce('copyfail2', 'copyTextureToTexture (resource) failed: ' + e.message); }")
    # A reused query can have multiple readbacks outstanding. Completions on
    # different buffers need not reach JS in issue order. Native GetData only
    # accepts the current 32-bit End sequence; an older callback must not replace
    # its result/done words. Equality also works when that counter wraps to zero.
    gpu = once(gpu, "function queryStore(q, result, seq) {\n\trefreshViews();", "function queryStore(q, result, seq) {\n\tif(!q||q.retired||(seq>>>0)!==(q.seq>>>0))return;\n\trefreshViews(q.addr+16);")
    gpu = once(gpu, "if (occlusion.next >= occlusion.capacity) { logOnce('qfull', 'occlusion query set exhausted'); return; }", "if (occlusion.next >= occlusion.capacity) { q.exhausted=true;standaloneGpuHealth.fault('occlusion-capacity','Visibility query budget exceeded; treating unmeasured geometry as visible.',{severity:'warn',invalidate:false});logOnce('qfull', 'occlusion query set exhausted'); return; }")
    gpu = once(gpu, "\tq.slots = [];\n\tocclusion.active = q;", "\tq.slots = [];q.exhausted=false;\n\tocclusion.active = q;")
    gpu = once(gpu, "pendingResolve.push({ q, seq, slots: q.slots });", "pendingResolve.push({ q, seq, slots: q.slots, exhausted:!!q.exhausted });")
    gpu = once(gpu, "\t\tconst k = r.slots.length;\n\t\tif (!k)", "\t\tconst k = r.slots.length;\n\t\tif(r.exhausted){queryStore(r.q,OCCLUSION_VISIBLE_COUNT,r.seq);continue}\n\t\tif (!k)")
    gpu = once(gpu, "\t\t\t\tif (o.inBG) gEpoch++;", "\t\t\t\tif(o.kind==='query'){o.retired=true;queries.delete(u32[p]);if(occlusion.active===o){endOcclusionInPass();occlusion.active=null}}\n\t\t\t\tif (o.inBG) gEpoch++;")
    gpu = once(gpu, "\t\t\t\tif (o.tex) { o.tex.destroy();", "\t\t\t\tStandaloneGPUHealth.destroyOwned(o);\n\t\t\t\tif (o.tex) { o.tex.destroy();")
    start = gpu.index('const bufferPool = new Map();')
    end = gpu.index('// Occlusion queries ended', start)
    if end <= start:
        raise ValueError('Pinned bufferPool section boundary changed')
    gpu = gpu[:start] + """const bufferPool = StandaloneGPUHealth.createPool();
function pooledBuffer(size,usage){return bufferPool.take(size,usage,()=>device.createBuffer({size,usage}))}
function releaseBuffer(buffer,size,usage){bufferPool.release(buffer,size,usage)}
""" + gpu[end:]
    gpu = once(gpu, "function retireEmptyArenas(){\n", "let standaloneLastArenaSweep=-Infinity;\nfunction retireEmptyArenas(){\n  const now=performance.now();if(now-standaloneLastArenaSweep<1000)return;standaloneLastArenaSweep=now;\n  bufferPool.prune();\n")
    gpu = once(gpu, "}, () => { res.map.destroy(); res.rb.destroy(); });", "}, (error) => { standaloneGpuHealth.fault('query-readback',error,{fatal:true}); for(let j=0;j<res.layout.length;j+=3)queryStore(res.layout[j].q,OCCLUSION_VISIBLE_COUNT,res.layout[j].seq); res.map.destroy(); res.rb.destroy(); });")
    gpu = once(gpu, "device.queue.onSubmittedWorkDone().then(() => { for (const e of evs) queryStore(e.q, e.q.type === 2 ? e.time : 1, e.seq); });", "device.queue.onSubmittedWorkDone().then(() => { for (const e of evs) queryStore(e.q, e.q.type === 2 ? e.time : 1, e.seq); },error=>{standaloneGpuHealth.fault('queue-completion',error,{fatal:true});for(const e of evs)queryStore(e.q,e.q.type===2?e.time:1,e.seq)});")
    gpu = once(gpu, "\t\t\tawait device.queue.onSubmittedWorkDone();\n\t\t\trefreshViews();\n\t\t\tconst addr = u32[p] + u32[p + 1] * 4294967296;\n\t\t\tAtomics.store(i32, w32(addr), u32[p + 2] | 0);\n\t\t\tAtomics.notify(i32, w32(addr));", "\t\t\tconst addr=u32[p]+u32[p+1]*4294967296,value=u32[p+2]|0;\n\t\t\ttry{await device.queue.onSubmittedWorkDone()}catch(error){standaloneGpuHealth.fault('fence-completion',error,{fatal:true})}finally{refreshViews(addr+4);Atomics.store(i32,w32(addr),value);Atomics.notify(i32,w32(addr))}")
    gpu = once(gpu, "\t\trefreshViews();\n\t\tu8.set(new Uint8Array(rb.getMappedRange(), 0, n), addr);", "\t\trefreshViews(addr+n);\n\t\tu8.set(new Uint8Array(rb.getMappedRange(), 0, n), addr);")
    gpu = once(gpu, "\trefreshViews();\n\tconst data = new Uint8Array(rb.getMappedRange());", "\trefreshViews(addr+Math.max(0,d-1)*slicePitch+Math.max(0,by-1)*rowPitch+rowBytes);\n\tconst data = new Uint8Array(rb.getMappedRange());")
    gpu = once(gpu, "if (flagAddr) { refreshViews();", "if (flagAddr) { refreshViews(flagAddr+4);")
    gpu = once(gpu, "readback(p).catch((e) => logLine('readback failed: ' + (e && e.message || e))).finally(done);", "readback(p).catch((e) => {standaloneGpuHealth.fault('resource-readback',e,{fatal:true});logLine('readback failed: ' + (e && e.message || e))}).finally(done);")
    gpu = once(gpu, "\twhile (tail !== head) {", "\twhile (tail !== head) {\n\t\tstandaloneGpuHealth.assertUsable();")
    gpu = once(gpu, "\tfor (;;) {\n\t\trefreshViews();\n\t\tconst head = Atomics.load(i32, hi);", "\tfor (;;) {\n\t\tif(standaloneGpuHealth.snapshot().fatal)return drainFailedRing();\n\t\trefreshViews();\n\t\tconst head = Atomics.load(i32, hi);")
    gpu = once(gpu, "\t\tlogLine('init failed: ' + (e && e.stack || e));", "\t\tstandaloneGpuHealth.fault('gpu-init',e,{fatal:true});\n\t\tlogLine('init failed: ' + (e && e.stack || e));")
    gpu = once(gpu, "\tawait loop();", "\ttry{await loop()}catch(error){standaloneGpuHealth.fault('command-stream',error,{fatal:true});await drainFailedRing()}")
    return gpu
