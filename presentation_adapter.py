"""Adapt the pinned GPU worker without replacing it with a speculative renderer."""
from runtime_adapters import once


def adapt_presentation(gpu, strict_skipped_draws=False):
    gpu = "importScripts('/game-presentation.js');\n" + gpu
    # The old timeout guard admits corrupt images. Keep its counter name as a
    # compatibility telemetry alias; publishing now uses the validated presenter.
    gpu = once(gpu, 'const standalonePresentation = StandalonePerformance.presentationGuard();',
               'const standalonePresentation = {get held(){return standaloneFramePresenter?.snapshot().held||0}};')
    declaration = r'''
let standaloneFramePresenter=null,standalonePipelineWaits=0,standalonePipelineWaitMs=0,standaloneThisPresentPublished=false;
const standalonePresentationHealth=typeof standaloneGpuHealth!=='undefined'?standaloneGpuHealth:{
  invalid:false,fatal:false,epoch:0,lastFault:null,
  snapshot(){return {frameInvalid:this.invalid,fatal:this.fatal,epoch:this.epoch,lastFault:this.lastFault}},
  beginFrame(){this.invalid=false},recovered(){if(!this.fatal)this.lastFault=null},
  fault(kind,message,{fatal=false}={}){this.invalid=true;this.fatal||=fatal;this.epoch++;this.lastFault={kind,message}}
};
const standalonePresentationChannel=typeof self!=='undefined'?new BroadcastChannel('game-health-'+new URLSearchParams(self.location.search).get('session')):null;
function standalonePresentationNotify(data){try{standalonePresentationChannel?.postMessage(data)}catch{}}
function standaloneEnsurePresenter(){
  if(!standaloneFramePresenter)standaloneFramePresenter=StandalonePresentation.createPresenter({
    device,canvas,context:canvasCtx,format:canvasFormat,encoder:getEncoder,
    flush:reason=>flush('standalone-'+reason),health:standalonePresentationHealth,
    notify:standalonePresentationNotify,strictSkippedDraws:STRICT_SKIPS,textureUsage:GPUTextureUsage
  });return standaloneFramePresenter;
}
function standaloneBeginFrameScope(){if(!isNode&&canvasCtx)standaloneEnsurePresenter().beginFrame()}
if(typeof self!=='undefined'&&new URLSearchParams(self.location.search).get('diagnostics')==='1'){
  const channel=new BroadcastChannel('game-diagnostics-'+new URLSearchParams(self.location.search).get('session'));
  channel.onmessage=e=>{const command=e.data?.command;if(standaloneFramePresenter)standaloneFramePresenter.inject(command)};
}
async function standaloneAwaitDrawPipeline(vsObj,psObj,vsProg,psProg,layout,p){
  const topo=TOPOLOGY[S.topo]||TOPOLOGY[4],strip=topo[1]&&S.ib.buf?(S.ib.fmt===57?'uint16':'uint32'):undefined;
  const strides=S.vb.map(v=>(v.buf&&objs.get(v.buf)?.gpu)?v.stride:0);
  const rc=pipelineRecipe(vsObj,psObj,layout,strides,S.topo,strip,S.blend.id?objs.get(S.blend.id):null,S.dss.id?objs.get(S.dss.id):null,S.rs?objs.get(S.rs):null,passInfo.rtInfo,passInfo.dsFormat,passInfo.roDepth,passInfo.roStencil);
  const cached=contentPipelines.get(recipeKey(rc));
  const began=performance.now();standalonePipelineWaits++;standaloneFramePresenter?.waiting();
  try{
    if(!cached?.done)throw Error('Pending pipeline has no completion signal');
    const pl=await StandalonePresentation.deadline(cached.done,30000,'Shader pipeline');refreshViews();
    if(!pl){standalonePresentationHealth.fault('pipeline-failed','A render pipeline could not be compiled',{fatal:false});skipDraw('failed pipeline');return}
    return doDraw(p);
  }catch(error){standalonePresentationHealth.fault('pipeline-timeout',String(error?.message||error),{fatal:true});skipDraw('pipeline timeout')}
  finally{standalonePipelineWaitMs+=performance.now()-began}
}
'''.replace('STRICT_SKIPS', 'true' if strict_skipped_draws else 'false')
    gpu = once(gpu, 'const RING_DATA = 64;', declaration + '\nconst RING_DATA = 64;')
    start = gpu.index('async function present(id) {')
    end = gpu.index('\n\t// debugging aid:', start)
    gpu = gpu[:start] + '''async function present(id) {
\tconst t = objs.get(id);
\tendPass();
\tstandaloneThisPresentPublished=false;
\tif(!isNode&&canvasCtx){
\t\tconst before=standaloneEnsurePresenter().snapshot().published;
\t\tconst after=await standaloneFramePresenter.present({source:t&&t.tex,width:t&&t.desc.size.width,height:t&&t.desc.size.height,sampleCount:t&&t.desc.sampleCount,skipped:skippedDraws,pendingSkipped:pendingSkips,errors:errorCount});
\t\tstandaloneThisPresentPublished=after.published>before;
\t\tif(typeof memoryChannel!=='undefined')memoryChannel.postMessage({presentation:{...standaloneFramePresenter.snapshot(),pipelineWaits:standalonePipelineWaits,pipelineWaitMs:standalonePipelineWaitMs}});
\t}
''' + gpu[end:]
    gpu = once(gpu, '\tpost({ ready: true });\n\tloadRecipes()', '\tstandaloneBeginFrameScope();\n\tpost({ ready: true });\n\tloadRecipes()')
    gpu = once(gpu, '\t\tfpsOverlayN++;', '\t\tif(standaloneThisPresentPublished)fpsOverlayN++;')
    gpu = once(gpu, 'if (pendingSkips !== skipsAtPresent) worldClean = 0;', 'if (pendingSkips !== skipsAtPresent || (!isNode && standaloneFramePresenter?.snapshot().reason)) worldClean = 0;')
    gpu = once(gpu, 'if ((worldClean && now - worldClean >= 1500) || now - worldSince >= 60000) {', 'if (((worldClean && now - worldClean >= 1500) || now - worldSince >= 60000) && (isNode || (standaloneFramePresenter?.snapshot().hasHistory && !standaloneFramePresenter.snapshot().reason))) {')
    gpu = once(gpu, 'function compileAsync(c, desc, vbReq, onDone) {\n\tpipelinesPending++;',
               'function compileAsync(c, desc, vbReq, onDone) {\n\tlet resolve; c.done=new Promise(r=>resolve=r);\n\tpipelinesPending++;')
    gpu = once(gpu, '\t\tif (onDone) onDone();\n\t};', '\t\tresolve(p);\n\t\tif (onDone) onDone();\n\t};')
    gpu = once(gpu, '\tdevice.createRenderPipelineAsync(desc).then((p) => { p.vbReq = vbReq; settle(p); }, (e) => { logLine(\'pipeline failed (\' + desc.label + \'): \' + (e && e.message)); settle(null); });',
               "\ttry { Promise.resolve(device.createRenderPipelineAsync(desc)).then((p)=>{p.vbReq=vbReq;settle(p)},(e)=>{logLine('pipeline failed ('+desc.label+'): '+(e&&e.message));settle(null)}) } catch(e){logLine('pipeline failed ('+desc.label+'): '+(e&&e.message));settle(null)}")
    gpu = once(gpu, '\t\t\tif (!pl) { pendingSkips++; skippedDraws++; return; }',
               '\t\t\tif (!pl) return standaloneAwaitDrawPipeline(vsObj,psObj,vsProg,psProg,layout,p);')
    gpu = once(gpu, "\tif (!pl) { skipDraw('if (!pl) { skippedDraws++; return; }'); return; }",
               "\tif (!pl) { standalonePresentationHealth.fault('pipeline-failed','A cached render pipeline is unavailable',{fatal:false});skipDraw('if (!pl) { skippedDraws++; return; }'); return; }")
    gpu = once(gpu, ' } doDraw(p); if (debugPsProbe)', ' } { const pendingDraw=doDraw(p);if(pendingDraw){await pendingDraw;refreshViews()} } if (debugPsProbe)')
    # A cached null source must invalidate every frame that actually uses it.
    # Prefetching an unused unsupported shader alone is not a failed frame.
    gpu = once(gpu, '\tif (sh.program !== undefined) return sh.program;', "\tif(sh.program!==undefined){if(sh.program===null)standalonePresentationHealth.fault('shader-source','Bound shader is unavailable: '+sh.hash,{fatal:false});return sh.program;}")
    gpu = once(gpu, "\tif (!rec || !rec.ok) { logOnce('noshader'", "\tif (!rec || !rec.ok) { standalonePresentationHealth.fault('untranslated-shader','Bound shader has no usable translation: '+sh.hash,{fatal:sh.stage===2});logOnce('noshader'")
    gpu = once(gpu, "\tif (!source) { logOnce('nosrc'", "\tif (!source) { standalonePresentationHealth.fault('shader-source','Bound shader source is unavailable: '+sh.hash,{fatal:false});logOnce('nosrc'")
    for check, reason in [("vsProg.groupBindings[0] && !g0", 'vertex bind group'), ("psProg && psProg.groupBindings[1] && !g1", 'pixel bind group')]:
        gpu = once(gpu, '\tif (' + check + ") { skipDraw('", '\tif (' + check + ") { standalonePresentationHealth.fault('draw-bindings','Required " + reason + " is unavailable',{fatal:false});skipDraw('")
    gpu = once(gpu, "\tif (!prog) { skippedDraws++; logOnce('dispatch-noprog'", "\tif (!prog) { standalonePresentationHealth.fault('compute-shader','An active compute shader is unavailable: '+cs.hash,{fatal:true});skippedDraws++;logOnce('dispatch-noprog'")
    gpu = once(gpu, "\tif (!cp || !cp.pl) { skippedDraws++; logOnce('dispatch-nopl'", "\tif (!cp || !cp.pl) { standalonePresentationHealth.fault('compute-pipeline','An active compute pipeline is unavailable: '+prog.label,{fatal:false});skippedDraws++;logOnce('dispatch-nopl'")
    gpu = once(gpu, "\tif (!g0) { skippedDraws++; logOnce('dispatch-nobg'", "\tif (!g0) { standalonePresentationHealth.fault('compute-bindings','Required compute bindings are unavailable: '+prog.label,{fatal:false});skippedDraws++;logOnce('dispatch-nobg'")
    fetch_start=gpu.index('async function fetchRetry(url, init) {')
    fetch_end=gpu.index('\nasync function fetchText', fetch_start)
    gpu=gpu[:fetch_start]+'''async function fetchRetry(url,init){
  return StandalonePresentation.fetchRetry(fetch,url,init);
}'''+gpu[fetch_end:]
    gpu = once(gpu, 'async function fetchText(url) { const r = await fetchRetry(url); return r.ok ? r.text() : null; }',
               "async function fetchText(url){return StandalonePresentation.fetchRetry(fetch,url,{}, {read:'text'})}")
    gpu = once(gpu, "fetchRetry(shaderUrl + '/' + (shaderIndex._packs && shaderIndex._packs[k] ? shaderIndex._packs[k].file : 'pack' + k + '.bin')).then((r) => (r.ok ? r.arrayBuffer() : null))",
               "StandalonePresentation.fetchRetry(fetch,shaderUrl+'/'+(shaderIndex._packs&&shaderIndex._packs[k]?shaderIndex._packs[k].file:'pack'+k+'.bin'),{}, {read:'arrayBuffer'})")
    # Do not poison the whole index for a failed fetch or JSON parse. Later
    # attempts can load a restored file; failures remain visible in health UI.
    gpu=once(gpu, "\t\ttry { idx = JSON.parse(await fetchText(shaderUrl + '/index.json')); } catch (e) { logLine('no shader index at ' + shaderUrl + ': ' + e.message); }",
             "\t\tidx=JSON.parse(await fetchText(shaderUrl+'/index.json'));if(!idx||typeof idx!=='object')throw Error('Invalid shader index');")
    gpu=once(gpu, '\t\tshaderIndex = idx;\n\t})());', "\t\tshaderIndex = idx;\n\t})().catch(e=>{shaderIndexP=null;standalonePresentationHealth.fault('shader-index',String(e?.message||e),{fatal:false});throw e}));")
    fetch_start=gpu.index('function fetchShaderSource(sh) {')
    fetch_end=gpu.index('\n// Prefetch:',fetch_start)
    gpu=gpu[:fetch_start]+r'''function fetchShaderSource(sh) {
  if(sh.fetchP)return sh.fetchP;
  sh.fetchP=(async()=>{
    if(sh.retryAt>performance.now())await new Promise(r=>setTimeout(r,sh.retryAt-performance.now()));
    await shaderIndexReady();const rec=shaderIndex[sh.hash];
    if(!rec||!rec.ok){
      standalonePresentationNotify({source:'presentation',kind:'unsupported-shader',severity:'info',message:'Unused shader has no usable '+STAGE_NAME[sh.stage]+' translation: '+sh.hash});
      sh.fetched=null;shadersReady++;return null;
    }
    let fetched=fetchedByHash.get(sh.hash)||null;
    if(!fetched?.text&&rec.p&&new URLSearchParams(self.location.search).get('nopack')!=='1'){
      try{fetched=await packShader(rec)}catch(e){logOnce('packfail'+rec.p[0],'Shader pack unavailable; retrying individual source: '+e.message)}
    }
    if(!fetched?.text){
      const text=await fetchText(shaderDir+'/'+sh.hash+'.wgsl');if(!text)throw Error('Empty WGSL source for '+sh.hash);
      const consts=rec.consts?JSON.parse(await fetchText(shaderDir+'/'+sh.hash+'.consts.json')):null;fetched={text,consts};
    }
    fetchedByHash.set(sh.hash,fetched);sh.fetched=fetched;sh.program=undefined;shadersReady++;return fetched;
  })().catch(error=>{
    sh.fetchFailures=(sh.fetchFailures||0)+1;sh.fetchP=null;sh.fetched=undefined;sh.program=undefined;sh.retryAt=performance.now()+1000;
    standalonePresentationHealth.fault('shader-source',String(error?.message||error),{fatal:sh.fetchFailures>=3});throw error;
  });return sh.fetchP;
}'''+gpu[fetch_end:]
    gpu=once(gpu, '\t\tfetchShaderSource(sh).finally(() => { shaderFetching--; pumpShaderQueue(); });', "\t\tfetchShaderSource(sh).catch(e=>{standalonePresentationHealth.fault('shader-source',String(e?.message||e),{fatal:false})}).finally(() => { shaderFetching--; pumpShaderQueue(); });")
    return gpu
