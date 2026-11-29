/* Visible, local recording controls. No capture channel exists without opt-in. */
(function(root){
  'use strict';
  function install({window:win=root,document:doc=win.document,autoTick=true}={}){
    if(new URLSearchParams(win.location.search).get('diagnostics')!=='1')return null;
    if(win.StandaloneFrameCapturePage)return win.StandaloneFrameCapturePage;
    const channel=new win.BroadcastChannel('game-capture-'+String(win.StandaloneSession||''));
    let panel=null,statusNode=null,lastReport=null,lastStatus=null,pendingDownload=false,interval=null;
    const command=name=>channel.postMessage({source:'page',command:name});
    function action(label,fn){const button=doc.createElement('button');button.type='button';button.textContent=label;button.addEventListener('click',fn);return button}
    function download(report){
      const url=win.URL.createObjectURL(new win.Blob([JSON.stringify(report)],{type:'application/json'})),anchor=doc.createElement('a');
      anchor.href=url;anchor.download='gta5web-published-frames-'+String(report.summary?.startedAt||'recording').replace(/[^0-9T]/g,'-')+'.json';anchor.click();win.setTimeout(()=>win.URL.revokeObjectURL(url),1000);
    }
    function render(){
      if(!panel||!statusNode)return;
      const s=lastStatus;
      if(!s||!s.startedAt){statusNode.textContent='Ready. Start after the game is visible; maximum 5 minutes / 20,000 published frames.';panel.dataset.captureState='ready';return}
      statusNode.textContent=(s.stopping?'Finishing readbacks':s.active?'Recording':'Stopped')+' · '+Math.round(s.elapsedMs/1000)+' s\nPublished '+s.published+' · sampled '+s.sampled+' · near-black '+s.nearBlack+'\nBlack transitions '+s.blackTransitions+' ('+s.fullySampledBlackTransitions+' with complete sample coverage)\nDropped '+s.dropped+' · failed '+s.failed+' · pending '+s.pending+' · missing sequences '+s.sequenceGaps+(s.lastError?'\nLast capture error: '+s.lastError:'');
      panel.dataset.captureState=s.stopping?'stopping':s.active?'recording':'stopped';
      panel.dataset.published=String(s.published);panel.dataset.sampled=String(s.sampled);panel.dataset.blackTransitions=String(s.blackTransitions);panel.dataset.dropped=String(s.dropped+s.failed+s.sequenceGaps);
    }
    function mount(){
      if(panel||!doc.body)return;
      const style=doc.createElement('style');style.textContent='#frame-capture-panel{position:fixed;right:10px;bottom:10px;z-index:80;width:min(350px,calc(100vw - 40px));max-height:42vh;overflow:auto;padding:12px;border:1px solid #8190a7;border-radius:6px;background:#151c27f5;color:#eff5ff;font:12px/1.4 system-ui}#frame-capture-panel p{margin:7px 0}#frame-capture-panel pre{font:11px/1.5 ui-monospace,monospace;white-space:pre-wrap}#frame-capture-panel button{margin:3px;padding:6px;border:1px solid #7789a6;border-radius:4px;background:#263951;color:white;font:inherit;cursor:pointer}';doc.head.append(style);
      panel=doc.createElement('aside');panel.id='frame-capture-panel';panel.setAttribute('aria-label','Published frame recording');
      const title=doc.createElement('strong');title.textContent='Published frame recording';
      const explanation=doc.createElement('p');explanation.textContent='Measures 32 × 18 points from each published GPU image. Black transitions also include deliberate fades and dark scenes. Missing samples are counted. Browser compositor and display flashes are outside this probe.';
      statusNode=doc.createElement('pre');statusNode.id='frame-capture-status';
      panel.append(title,explanation,action('Start frame recording',()=>{lastReport=null;command('start');statusNode.textContent='Starting frame recording…'}),action('Stop frame recording',()=>{command('stop');statusNode.textContent='Finishing GPU readbacks…'}),action('Download frame recording',()=>{pendingDownload=true;command('report');statusNode.textContent='Preparing local JSON report…'}),statusNode);
      doc.body.append(panel);render();command('status');
    }
    channel.onmessage=event=>{
      const data=event.data;if(data?.source!=='gpu-capture')return;
      if(data.status)lastStatus=data.status;
      if(data.kind==='capture-report'&&data.report){lastReport=data.report;lastStatus=data.report.summary;if(pendingDownload){pendingDownload=false;download(lastReport)}}
      if(data.kind==='capture-status'||data.kind==='capture-report')render();
    };
    if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
    if(autoTick)interval=win.setInterval(render,500);
    win.addEventListener('pagehide',event=>{if(!event.persisted){channel.close();if(interval!==null)win.clearInterval(interval)}});
    const api={command,render,snapshot:()=>({status:lastStatus,report:lastReport})};win.StandaloneFrameCapturePage=api;return api;
  }
  if(typeof module==='object'&&module.exports)module.exports={install};else if(root.document)install();
})(globalThis);
