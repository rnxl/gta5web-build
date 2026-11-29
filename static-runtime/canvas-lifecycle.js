(function(root){
  'use strict';
  function renderSize(size,{maxWidth=3840,maxHeight=2160,maxPixels=4*1048576}={}){
    let [w,h]=size.map(Number);
    if(!Number.isFinite(w)||!Number.isFinite(h)||w<=0||h<=0)[w,h]=[Math.min(1280,maxWidth),Math.min(720,maxHeight)];
    // Two RGBA8 retained-frame textures share the presenter's 32 MiB budget.
    maxPixels=Math.max(320*240,maxPixels);
    const scale=Math.min(1,maxWidth/w,maxHeight/h,Math.sqrt(maxPixels/(w*h)));
    w=Math.max(320,Math.floor(w*scale/2)*2);h=Math.max(240,Math.floor(h*scale/2)*2);
    if(w*h>maxPixels){if(w/320>=h/240)w=Math.max(320,Math.floor(maxPixels/h/2)*2);else h=Math.max(240,Math.floor(maxPixels/w/2)*2)}
    return [w,h];
  }
  function fit(canvas,[w,h],{width,height}){
    if(![w,h,width,height].every(n=>Number.isFinite(n)&&n>0))return false;
    let cw=width,ch=width*h/w;if(ch>height){ch=height;cw=ch*w/h}
    // CSS only: assigning canvas.width/height after transfer clears/rebuilds
    // its drawing buffer. A hidden zero-size viewport keeps the last CSS fit.
    canvas.style.width=cw+'px';canvas.style.height=ch+'px';canvas.style.left=((width-cw)/2)+'px';canvas.style.top=((height-ch)/2)+'px';return true;
  }
  function install({window:win=root,document:doc=win.document,now=()=>Date.now(),autoTick=true,startupTimeoutMs=120000,frameTimeoutMs=10000}={}){
    if(win.StandaloneRuntimeHealth)return win.StandaloneRuntimeHealth;
    const faults=new Map(),events=[],metrics={},q=new URLSearchParams(win.location.search),diagnostics=q.get('diagnostics')==='1';
    let panel=null,debugPanel=null,lastProgressAt=now(),lastFrameAt=now(),lastStage='Starting the engine',lastPct=-1,wasReady=false,releasing=false,blockedInput=false,interval;
    const channels=[];const session=String(win.StandaloneSession||'');
    function ready(){return !!doc.body?.classList.contains('game-ready')}
    function releaseInput(){
      if(releasing)return;releasing=true;
      try{const input=win.StandaloneInput?.controller;input?.release();input?.setReady(false);if(doc.pointerLockElement)doc.exitPointerLock();blockedInput=true}finally{releasing=false}
    }
    function recoverInput(){if(!faults.size&&blockedInput&&ready()&&doc.visibilityState!=='hidden'){blockedInput=false;win.StandaloneInput?.controller?.setReady(true)}}
    function bounded(value){
      const budget={chars:4096,nodes:128};
      function copy(v,depth){
        if(--budget.nodes<0||depth>4)return '[truncated]';
        if(v===null||typeof v==='number'||typeof v==='boolean')return v;
        if(typeof v==='string'){const text=v.slice(0,Math.min(1200,Math.max(0,budget.chars)));budget.chars-=text.length;return text}
        if(Array.isArray(v))return v.slice(0,16).map(x=>copy(x,depth+1));
        if(typeof v==='object'){const result=Object.create(null);for(const [k,x]of Object.entries(v).slice(0,16))result[k.slice(0,80)]=copy(x,depth+1);return result}
        return String(v).slice(0,80);
      }
      return copy(value,0);
    }
    function snapshot(){return {schema:1,at:new Date(now()).toISOString(),page:win.location.pathname,profile:q.get('profile')||'balanced',faults:[...faults.values()],events:events.slice(),metrics:{...metrics},memory:bounded(win.StandaloneMemoryMonitor?.snapshot?.()||null),verification:'Observed events and counters; not proof that every possible rendering failure has been eliminated.'}}
    function download(){
      const url=win.URL.createObjectURL(new win.Blob([JSON.stringify(snapshot(),null,2)],{type:'application/json'})),a=doc.createElement('a');a.href=url;a.download='gta5web-runtime-diagnostics.json';a.click();win.setTimeout(()=>win.URL.revokeObjectURL(url),1000);
    }
    function action(label,fn){const b=doc.createElement('button');b.textContent=label;b.type='button';b.addEventListener('click',fn);return b}
    function mount(){
      if(panel||!doc.body)return;
      const css=doc.createElement('style');css.textContent='#runtime-health-panel,#runtime-diagnostics{position:fixed;z-index:70;left:12px;bottom:12px;max-width:min(540px,calc(100vw - 24px));padding:14px;background:#171d27f5;color:#edf3ff;border:1px solid #8292aa;border-radius:6px;font:13px/1.45 system-ui;box-shadow:0 8px 30px #0008}#runtime-health-panel[hidden]{display:none}#runtime-health-panel p,#runtime-diagnostics p{margin:7px 0}#runtime-health-panel button,#runtime-diagnostics button{font:inherit;padding:7px;margin:3px;border:1px solid #70809a;background:#273b55;color:white;border-radius:4px;cursor:pointer}#runtime-diagnostics{bottom:auto;top:8px;max-height:45vh;overflow:auto;font-size:11px}#runtime-diagnostics pre{max-height:130px;overflow:auto;white-space:pre-wrap}';doc.head.append(css);
      panel=doc.createElement('aside');panel.id='runtime-health-panel';panel.setAttribute('role','alert');panel.hidden=true;
      const title=doc.createElement('strong');title.id='runtime-health-title';const message=doc.createElement('p');message.id='runtime-health-message';
      panel.append(title,message,action('Reload game',()=>win.location.reload()),action('Reload with Smooth profile',()=>{const next=new URLSearchParams(win.location.search);win.StandalonePerformance?.select(next,'smooth');next.set('profile','smooth');win.location.replace('/index.html?'+next)}),action('Download diagnostics',download));doc.body.append(panel);
      if(diagnostics){
        debugPanel=doc.createElement('aside');debugPanel.id='runtime-diagnostics';debugPanel.setAttribute('aria-label','Rendering diagnostics');const heading=doc.createElement('strong');heading.textContent='Rendering diagnostics';debugPanel.append(heading);
        const commandChannel=new win.BroadcastChannel('game-diagnostics-'+session);channels.push(commandChannel);
        for(const [label,command]of [['Hold next frame','hold-next-frame'],['Simulate missing pipeline','simulate-missing-pipeline'],['Invalidate next frame','invalidate-next-frame'],['Trigger GPU validation error','simulate-gpu-validation'],['Simulate GPU device loss','simulate-device-loss']])debugPanel.append(action(label,()=>{commandChannel.postMessage({command});debugPanel.querySelector('p').textContent='Requested: '+command}));
        const status=doc.createElement('p');status.id='runtime-diagnostic-status';status.textContent='Waiting for a diagnostic action.';const summary=doc.createElement('pre');summary.id='runtime-diagnostic-metrics';debugPanel.append(status,summary,action('Download diagnostics',download));doc.body.append(debugPanel);
      }
    }
    function render(){
      mount();if(!panel)return;
      const fault=[...faults.values()].sort((a,b)=>Number(b.fatal)-Number(a.fatal)||b.at-a.at)[0];panel.hidden=!fault;
      doc.body.dataset.runtimeFault=faults.size?'active':'none';
      if(fault){panel.querySelector('strong').textContent=fault.fatal?'Game rendering needs recovery':'Rendering or loading is waiting';panel.querySelector('p').textContent=fault.message}
      if(debugPanel)debugPanel.querySelector('pre').textContent=JSON.stringify(metrics,null,2).slice(0,4000);
    }
    function receive(data){
      if(!data||typeof data!=='object')return;
      const event={source:String(data.source||'runtime').slice(0,80),kind:String(data.kind||'runtime-message').slice(0,80),severity:String(data.severity||'info').slice(0,10),message:String(data.message||'').slice(0,1200),at:now()};
      event.fatal=!!(data.fatal||data.gpuHealth?.fatal||data.recovery==='reload');events.push(event);if(events.length>64)events.shift();
      if(['frame-recovered','frame-restored','frame-resumed','gpu-recovered','recovered'].includes(event.kind)){
        if(!faults.get(event.source)?.fatal)faults.delete(event.source);
        lastFrameAt=now();
      }else if(event.severity==='error'||event.severity==='warn'){
        if(!faults.has(event.source)&&faults.size>=16){const old=[...faults].find(([,value])=>!value.fatal)||faults.entries().next().value;faults.delete(old[0])}
        faults.set(event.source,event);
      }
      if(data.gpuHealth)metrics.gpuHealth=bounded(data.gpuHealth);
      if(data.presentation)metrics.presentation=bounded(data.presentation);
      if(faults.size)releaseInput();else recoverInput();render();
      if(debugPanel&&['diagnostic-ack','diagnostic-applied'].includes(event.kind))debugPanel.querySelector('p').textContent='Diagnostic applied: '+String(data.command||data.diagnostic||event.message);
      if(doc.body)doc.body.dataset.runtimeFault=faults.size?'active':'none';
    }
    function progress(message){
      if(!message||typeof message!=='object')return;
      if(message.error){receive({source:'engine',kind:'startup-error',severity:'error',message:String(message.error),fatal:true,recovery:'reload'});return}
      let advanced=false;
      if(Number.isFinite(message.pct)&&message.pct>lastPct){lastPct=message.pct;advanced=true}
      if(Number.isFinite(message.dl)&&message.dl>0){metrics.downloadedBytes=(metrics.downloadedBytes||0)+message.dl;advanced=true}
      if(typeof message.label==='string'&&message.label!==lastStage){lastStage=message.label;advanced=true}
      if(advanced){lastProgressAt=now();if(!faults.get('startup')?.fatal)faults.delete('startup');recoverInput();render()}
    }
    function engine(data){if(data?.ch==='game-progress')progress(data.msg);if(data?.ch==='game-crash')receive({source:'engine',kind:data.msg?.kind||'engine-crash',message:data.msg?.text||'The engine stopped',severity:'error',fatal:true,recovery:'reload'})}
    function check(){
      const t=now(),isReady=ready();
      if(doc.visibilityState==='hidden'){lastProgressAt=t;lastFrameAt=t;return}
      if(isReady&&!wasReady){lastFrameAt=t;faults.delete('startup')}
      wasReady=isReady;
      if(!isReady&&t-lastProgressAt>startupTimeoutMs&&!faults.has('startup'))receive({source:'startup',kind:'startup-stalled',severity:'warn',message:'Startup has not advanced for '+Math.round((t-lastProgressAt)/1000)+' seconds. Last stage: '+lastStage+'. Reloading with Smooth reduces resource and worker pressure.'});
      if(isReady&&t-lastFrameAt>frameTimeoutMs&&!faults.has('watchdog'))receive({source:'watchdog',kind:'frame-stalled',severity:'warn',message:'No completed rendering update has arrived for '+Math.round((t-lastFrameAt)/1000)+' seconds. The diagnostic report records the last renderer and streaming events.'});
      render();
    }
    function memory(data){
      if(!data||typeof data!=='object')return;
      for(const [key,value]of Object.entries(data).slice(0,32))if(!['__proto__','prototype','constructor'].includes(key)&&(Object.hasOwn(metrics,key)||Object.keys(metrics).length<64))metrics[key.slice(0,80)]=bounded(value);
      const sequence=data.presentation?.published??data.presentation?.accepted??data.acceptedFrames??data.presentedFrames;
      if(Number.isFinite(sequence))memory.hasPublishedSequence=true;
      if(Number.isFinite(sequence)&&sequence!==memory.lastSequence){memory.lastSequence=sequence;lastFrameAt=now();faults.delete('watchdog');recoverInput()}
      // Legacy source metrics do not count accepted frames separately.
      else if(!memory.hasPublishedSequence&&sequence===undefined&&Number.isFinite(data.fps)&&data.fps>0){lastFrameAt=now();faults.delete('watchdog');recoverInput()}
    }
    const health=new win.BroadcastChannel('game-health-'+session),meter=new win.BroadcastChannel('game-memory-'+session);health.onmessage=e=>receive(e.data);meter.onmessage=e=>memory(e.data);channels.push(health,meter);
    win.addEventListener('error',e=>{if(e.filename){try{if(new URL(e.filename,win.location.href).origin!==win.location.origin)return}catch{}}receive({source:'page',kind:'page-error',severity:'error',message:e.message||'A game page script failed.',fatal:true,recovery:'reload'})});
    win.addEventListener('unhandledrejection',e=>{if(e.reason?.name==='NotAllowedError')return;receive({source:'page',kind:'page-rejection',severity:'error',message:String(e.reason?.message||e.reason),fatal:true,recovery:'reload'})});
    win.addEventListener('standalone:controls',e=>{if(faults.size&&e.detail?.ready&&!releasing)releaseInput()});
    doc.addEventListener('visibilitychange',()=>{lastProgressAt=now();lastFrameAt=now();if(doc.visibilityState!=='hidden')recoverInput()});
    win.addEventListener('pageshow',()=>{lastProgressAt=now();lastFrameAt=now()});
    win.addEventListener('pagehide',e=>{if(!e.persisted){channels.forEach(ch=>ch.close());if(interval)win.clearInterval(interval)}});
    if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',render,{once:true});else render();
    if(autoTick)interval=win.setInterval(check,1000);
    const api={receive,progress,engine,check,snapshot};win.StandaloneRuntimeHealth=api;return api;
  }
  const api={renderSize,fit,install,fault:event=>root.StandaloneRuntimeHealth?.receive(event),engine:data=>root.StandaloneRuntimeHealth?.engine(data)};
  root.StandaloneCanvasLifecycle=api;if(typeof module!=='undefined')module.exports=api;
  else if(root.document)install();
})(globalThis);
