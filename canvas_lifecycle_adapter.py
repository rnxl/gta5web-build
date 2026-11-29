"""Page/loader fault reporting and safe CSS surface sizing for the pinned build."""
from runtime_adapters import once


def adapt_page(page):
    page=once(page,'<script src="/game-performance.js"></script>','<script src="/canvas-lifecycle.js"></script>\n<script src="/game-performance.js"></script>')
    page=once(page,'if (forced) return [+forced[1], +forced[2]];',"if (forced) return StandaloneCanvasLifecycle.renderSize([+forced[1],+forced[2]],{maxWidth:lowMemory?1280:3840,maxHeight:lowMemory?720:2160});")
    page=once(page,'return [Math.max(320, Math.round(w / 2) * 2), Math.max(240, Math.round(h / 2) * 2)];','return StandaloneCanvasLifecycle.renderSize([w,h],{maxWidth:cap[0],maxHeight:cap[1]});')
    start=page.index('const fitCanvas = ([bw, bh]) => {')
    end=page.index('\nfitCanvas(startSize);',start)
    page=page[:start]+"const fitCanvas = size => StandaloneCanvasLifecycle.fit(canvas,size,{width:innerWidth,height:innerHeight});"+page[end:]
    page=once(page,'const fromEngine = (d) => {','const fromEngine = (d) => { StandaloneCanvasLifecycle.engine(d);')
    start=page.index('\t\tif (m.gpuLost) {')
    end=page.index('\n\t\tif (m.error)',start)
    page=page[:start]+"""\t\tif(m.gpuLost){
      hud.style.color='#f66';hud.textContent='The graphics device stopped. Use the recovery controls to reload the game.';
      StandaloneCanvasLifecycle.fault({source:'gpu',kind:'device-lost',severity:'error',message:String(m.gpuLost),fatal:true,recovery:'reload'});return;
    }"""+page[end:]
    start=page.index('function staleBuildCheck(file) {')
    end=page.index('\nconst worker = new Worker(',start)
    page=page[:start]+"""function staleBuildCheck(file){
      StandaloneCanvasLifecycle.fault({source:'loader',kind:'missing-build-file',severity:'error',message:'The local build file '+String(file)+' is missing. Verify or prepare the package before reloading.',fatal:true,recovery:'reload'});
    }
"""+page[end:]
    page=once(page,"worker.onerror = (e) => { hud.textContent = 'worker error: ' + e.message; staleBuildCheck('loader.js'); };", "worker.onerror = (e) => { hud.textContent='worker error: '+e.message; StandaloneCanvasLifecycle.fault({source:'loader',kind:'worker-error',severity:'error',message:e.message,recovery:'reload',fatal:true}); };\n\tworker.onmessageerror=()=>StandaloneCanvasLifecycle.fault({source:'loader',kind:'worker-message-error',severity:'error',message:'The engine worker could not deliver a required message.',recovery:'reload',fatal:true});")
    page=once(page,'worker.postMessage({\n\t\tcanvas:',"worker.postMessage({\n\t\tdiagnostics: q.get('diagnostics')==='1',\n\t\tcanvas:")
    return page


def adapt_loader(loader):
    loader=once(loader,"const B = m.base || '';", "if(m.diagnostics)gq.set('diagnostics','1');\n\tconst B = m.base || '';")
    loader=once(loader,"\tconst m = ev.data;", """\tconst m = ev.data;
  const lifecycleChannel=new BroadcastChannel('game-health-'+m.session);
  const lifecycleFault=(source,kind,message)=>lifecycleChannel.postMessage({source,kind,severity:'error',message:String(message),fatal:true,recovery:'reload'});
  self.addEventListener('error',e=>lifecycleFault('loader','worker-error',e.message));
  self.addEventListener('unhandledrejection',e=>lifecycleFault('loader','worker-rejection',e.reason?.message||e.reason));""")
    loader=once(loader,"gpu.onerror = (e) => console.error('gpu worker failed to load: ' + e.message);", """gpu.onerror = (e) => {console.error('gpu worker failed: '+e.message);lifecycleFault('gpu','worker-error',e.message)};
  io.onerror=e=>lifecycleFault('io','worker-error',e.message);
  gpu.onmessageerror=()=>lifecycleFault('gpu','worker-message-error','GPU worker message could not be decoded.');
  io.onmessageerror=()=>lifecycleFault('io','worker-message-error','I/O worker message could not be decoded.');""")
    return loader
