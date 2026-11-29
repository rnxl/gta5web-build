/* Persistent output mute. The native mixer and AudioWorklet keep draining normally. */
(function(root,factory){
  'use strict';
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else {root.StandaloneAudio=api;root.StandaloneAudioController=api.install({window:root});}
})(typeof globalThis!=='undefined'?globalThis:self,function(){
  'use strict';
  const storageKey='gta5web-audio-muted';
  function install(options={}){
    const win=options.window||window,doc=options.document||win.document;
    if(win.StandaloneAudioController)return win.StandaloneAudioController;
    let storage=options.storage;
    if(storage===undefined){try{storage=win.localStorage}catch{storage=null}}
    const query=new URLSearchParams(options.search===undefined?win.location?.search||'':options.search);
    let saved=null;
    try{saved=storage?.getItem(storageKey)}catch{}
    // A mute URL is affirmative and persistent. A URL containing muted=0 must
    // never override a saved mute, including an old Story/Sandbox link.
    let muted=query.get('muted')==='1'||saved==='1';
    const connections=new Set(),byNode=new WeakMap();
    let checkbox=null,status=null;
    function persist(){try{storage?.setItem(storageKey,muted?'1':'0')}catch{}}
    if(query.get('muted')==='1')persist();
    function update(){
      if(checkbox)checkbox.checked=muted;
      if(status)status.textContent=muted?'Sound muted':'Sound on';
      if(doc.body)doc.body.dataset.gameAudio=muted?'muted':'on';
    }
    function apply(gain,context){
      const value=muted?0:1;
      gain.gain.cancelScheduledValues(context.currentTime);
      gain.gain.setValueAtTime(value,context.currentTime);
      gain.gain.value=value;
    }
    function updateNavigation(){
      // Keep an explicit checkbox choice across reloads even when browser
      // storage is unavailable, and avoid stale muted=1 mode links after an
      // explicit unmute. No navigation or audio-context restart is needed.
      if(win.location?.href&&win.history?.replaceState){
        try{const url=new URL(win.location.href);url.searchParams.set('muted',muted?'1':'0');win.history.replaceState(win.history.state,'',url.href)}catch{}
      }
      for(const link of doc.getElementById('game-mode-bar')?.querySelectorAll?.('a')||[]){
        try{const url=new URL(link.href,win.location.href);url.searchParams.set('muted',muted?'1':'0');link.href=url.href}catch{}
      }
    }
    const api={
      snapshot(){return {muted,connected:connections.size}},
      setMuted(value){
        if(typeof value!=='boolean')throw TypeError('Mute preference must be boolean');
        muted=value;
        for(const {gain,context}of connections)apply(gain,context);
        persist();update();updateNavigation();
        return api.snapshot();
      },
      connect(context,node){
        const existing=byNode.get(node);if(existing)return existing.gain;
        const gain=context.createGain();
        // Set zero before either edge is connected: a previously running
        // AudioContext cannot emit a startup burst while muted.
        apply(gain,context);
        gain.connect(context.destination);
        node.connect(gain);
        const entry={context,node,gain};connections.add(entry);byNode.set(node,entry);
        update();return gain;
      }
    };
    win.StandaloneAudioController=api;
    function mount(){
      if(doc.getElementById('game-audio-setting'))return;
      const label=doc.createElement('label');label.id='game-audio-setting';
      label.style.cssText='display:inline-flex;align-items:center;gap:6px;padding:4px 8px;font:12px system-ui;cursor:pointer';
      checkbox=doc.createElement('input');checkbox.type='checkbox';checkbox.setAttribute('aria-label','Mute game sound');
      status=doc.createElement('span');status.id='game-audio-status';status.setAttribute('aria-live','polite');
      checkbox.addEventListener('change',()=>api.setMuted(checkbox.checked));
      label.append(checkbox,status);
      const bar=doc.getElementById('game-mode-bar');
      if(bar)bar.append(label);
      else {label.style.cssText+=';position:fixed;top:8px;left:8px;z-index:80;background:#18202bee;color:white;border:1px solid #8293a8';doc.body.append(label)}
      update();
    }
    // Cross-tab changes can reinforce silence, but only an explicit choice in
    // this page can restore sound. Visibility, gestures and mode changes never do.
    win.addEventListener('storage',event=>{if(event.key===storageKey&&event.newValue==='1')api.setMuted(true)});
    if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
    return api;
  }
  return {install,storageKey};
});
