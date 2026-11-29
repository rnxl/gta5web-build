(function(root){
  'use strict';
  const storageKey='gta5web-keep-screen-awake';

  function install(options={}){
    const win=options.window||root,doc=options.document||win.document;
    if(win.StandaloneScreenAwakeController)return win.StandaloneScreenAwakeController;
    const nav=options.navigator||win.navigator||{};
    const now=options.now||(()=>Date.now());
    const setTimer=options.setTimeout||win.setTimeout.bind(win);
    const clearTimer=options.clearTimeout||win.clearTimeout.bind(win);
    const retryDelayMs=Math.max(1000,options.retryDelayMs??10000);
    const stableHoldMs=Math.max(retryDelayMs,options.stableHoldMs??60000);
    const maxQuickReleases=Math.max(1,options.maxQuickReleases??3);
    let storage;
    try{storage=options.storage===undefined?win.localStorage:options.storage}catch{}
    let enabled=true;
    try{const saved=storage?.getItem(storageKey);if(saved==='0'||saved==='false')enabled=false}catch{}

    let active=true,destroyed=false,wasVisible=doc.visibilityState==='visible';
    let sentinel=null,pending=null,timer=null,generation=0,blocked=null;
    let lastRequestAt=-Infinity,heldAt=0,quickReleases=0,retiring=0;
    let status='released',reason='starting',message='Screen wake lock released.';
    let requests=0,releases=0,element=null,checkbox=null,statusElement=null,style=null,lastReport='';
    const listeners=[];
    const supported=()=>typeof nav.wakeLock?.request==='function';
    const visible=()=>doc.visibilityState==='visible';
    const eligible=()=>!destroyed&&active&&enabled&&visible();
    function listen(target,type,handler){target.addEventListener(type,handler);listeners.push([target,type,handler])}
    function snapshot(){return {enabled,status,reason,pending:!!pending,held:!!sentinel&&!sentinel.released,requests,releases,quickReleases,supported:supported(),visible:visible(),active:active&&!destroyed}}
    function display(){
      if(checkbox)checkbox.checked=enabled;
      if(statusElement)statusElement.textContent=message;
      if(element){element.dataset.wakeLockStatus=status;element.dataset.wakeLockReason=reason}
      if(doc.body){doc.body.dataset.screenWakeLock=status;doc.body.dataset.screenAwakeEnabled=String(enabled)}
    }
    function publish(nextStatus,nextReason,nextMessage){
      status=nextStatus;reason=nextReason;message=nextMessage;display();
      const reportKey=[enabled,status,reason,message].join('|');
      if(reportKey!==lastReport){
        lastReport=reportKey;
        // Display-sleep prevention is informational, never a renderer/input fault.
        try{win.StandaloneRuntimeHealth?.receive({source:'screen-awake',kind:'wake-lock-'+status,severity:'info',message,screenWakeLock:snapshot()})}catch{}
      }
    }
    function cancelTimer(){if(timer!==null){clearTimer(timer);timer=null}}
    function releaseDetached(lock){
      if(!lock||lock.released)return Promise.resolve();
      retiring++;
      return Promise.resolve().then(()=>lock.release()).catch(error=>{
        if(!destroyed)publish('unavailable','release-rejected','Screen wake lock release was rejected ('+errorName(error)+'). Hiding or closing the page releases it.');
      }).finally(()=>{retiring--;if(eligible()&&!blocked)ensure()});
    }
    function releaseCurrent(){
      const lock=sentinel;sentinel=null;
      if(lock){lock.removeEventListener?.('release',onRelease);releases++;releaseDetached(lock)}
    }
    function errorName(error){return String(error?.name||'request rejected').slice(0,60)}
    function schedule(delay){
      if(timer!==null||!eligible()||blocked)return;
      timer=setTimer(()=>{timer=null;ensure()},Math.max(0,delay));
    }
    function onRelease(event){
      if(!sentinel||(event?.target&&event.target!==sentinel))return;
      const lock=sentinel;sentinel=null;lock.removeEventListener?.('release',onRelease);releases++;
      if(!eligible())return;
      // Rapid browser/system releases must not turn into an acquisition loop.
      quickReleases=now()-heldAt>=stableHoldMs?0:quickReleases+1;
      if(quickReleases>=maxQuickReleases){
        blocked='retry-limit';
        publish('unavailable','retry-limit','Screen wake lock unavailable after repeated system releases. Switch back to this page or re-enable the setting to retry.');
        return;
      }
      publish('released','system-release','Screen wake lock released by the system. Retrying while this page stays visible.');
      schedule(retryDelayMs*Math.max(1,quickReleases));
    }
    function ensure(){
      if(!eligible()||sentinel||pending||retiring||timer!==null||blocked)return;
      if(!supported()){
        blocked='unsupported';
        publish('unavailable','unsupported','Screen wake lock unavailable in this browser. Display sleep settings still apply.');
        return;
      }
      const wait=lastRequestAt+retryDelayMs-now();
      if(wait>0){schedule(wait);return}
      const requestGeneration=generation;lastRequestAt=now();requests++;
      // Set pending before invoking browser code, including synchronous failures.
      pending=Promise.resolve().then(()=>nav.wakeLock.request('screen')).then(async lock=>{
        if(!lock||typeof lock.release!=='function')throw new TypeError('Invalid wake lock sentinel');
        if(requestGeneration!==generation||!eligible()){
          await releaseDetached(lock);return;
        }
        if(lock.released){
          quickReleases++;
          if(quickReleases>=maxQuickReleases){blocked='retry-limit';publish('unavailable','retry-limit','Screen wake lock unavailable after repeated system releases. Re-enable the setting to retry.')}
          else{publish('released','system-release','Screen wake lock was already released by the system. Retrying while this page stays visible.');schedule(retryDelayMs*quickReleases)}
          return;
        }
        sentinel=lock;heldAt=now();lock.addEventListener('release',onRelease);
        publish('held','held','Screen wake lock held while this page is visible.');
      }).catch(error=>{
        if(requestGeneration!==generation||!eligible())return;
        blocked='rejected';
        publish('unavailable','rejected','Screen wake lock unavailable ('+errorName(error)+'). Display sleep settings still apply.');
      }).finally(()=>{
        pending=null;
        // Visibility may have changed while the browser's request was pending.
        if(eligible()&&!sentinel&&!blocked&&timer===null)ensure();
      });
      publish('released','requesting','Requesting screen wake lock…');
    }
    function suspend(why){
      generation++;cancelTimer();releaseCurrent();
      publish('released',why,why==='disabled'?'Screen wake lock released. Display sleep settings apply.':'Screen wake lock released while this page is hidden.');
    }
    function refresh(){
      if(destroyed)return;
      blocked=null;quickReleases=0;
      if(eligible())ensure();
    }
    function setEnabled(value){
      value=!!value;
      if(value===enabled)return;
      enabled=value;
      try{storage?.setItem(storageKey,enabled?'1':'0')}catch{}
      if(!enabled)suspend('disabled');
      else{blocked=null;quickReleases=0;publish('released','enabled','Screen wake lock enabled. Waiting for a visible page.');ensure()}
    }
    function mount(){
      if(destroyed||options.mount===false||element||!doc.body)return;
      element=doc.createElement('div');element.id='screen-awake-setting';
      const label=doc.createElement('label'),text=doc.createElement('span');
      checkbox=doc.createElement('input');checkbox.type='checkbox';checkbox.checked=enabled;checkbox.setAttribute('aria-describedby','screen-awake-status');
      text.textContent='Keep screen awake while playing';label.append(checkbox,text);
      statusElement=doc.createElement('span');statusElement.id='screen-awake-status';statusElement.setAttribute('role','status');statusElement.setAttribute('aria-live','polite');
      element.append(label,statusElement);
      style=doc.createElement('style');style.id='screen-awake-style';
      style.textContent='#screen-awake-setting{color:#eee;font:12px/1.35 system-ui,sans-serif;padding:5px 9px;text-align:left;max-width:340px}#screen-awake-setting label{display:flex;align-items:center;gap:7px;cursor:pointer}#screen-awake-setting input{margin:0;accent-color:#a4c5f9}#screen-awake-setting input:focus-visible{outline:2px solid white;outline-offset:3px}#screen-awake-status{display:block;font-size:10px;color:#bcc7d7;margin:3px 0 0 20px}.screen-awake-floating{position:fixed;left:12px;bottom:12px;z-index:20;background:#10151ce8;border:1px solid #ffffff25;border-radius:6px;max-width:calc(100vw - 42px)!important}.game-mouse-locked #screen-awake-setting{display:none}';
      (doc.head||doc.body).append(style);
      const bar=doc.getElementById?.('game-mode-bar');
      if(!bar)element.className='screen-awake-floating';
      (bar||doc.body).append(element);
      listen(checkbox,'change',()=>setEnabled(checkbox.checked));display();
    }
    function destroy(){
      if(destroyed)return;
      destroyed=true;active=false;generation++;cancelTimer();releaseCurrent();
      for(const [target,type,handler]of listeners)target.removeEventListener?.(type,handler);
      publish('released','destroyed','Screen wake lock released.');
      element?.remove();style?.remove();
      if(win.StandaloneScreenAwakeController===controller)delete win.StandaloneScreenAwakeController;
    }
    listen(doc,'visibilitychange',()=>{
      const isVisible=visible();
      if(!isVisible)suspend('hidden');
      else if(!wasVisible){blocked=null;quickReleases=0;ensure()}
      wasVisible=isVisible;
    });
    listen(win,'pagehide',()=>{active=false;suspend('pagehide')});
    listen(win,'pageshow',()=>{
      const wasActive=active;active=true;wasVisible=visible();
      if(!wasActive){blocked=null;quickReleases=0;ensure()}
    });
    const controller={setEnabled,refresh,snapshot,destroy};
    win.StandaloneScreenAwakeController=controller;
    if(doc.readyState==='loading')listen(doc,'DOMContentLoaded',mount);else mount();
    if(!enabled)suspend('disabled');else if(visible())ensure();else publish('released','hidden','Screen wake lock released while this page is hidden.');
    return controller;
  }
  const api={install,storageKey};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else{root.StandaloneScreenAwake=api;if(root.document)api.controller=install()}
})(globalThis);
