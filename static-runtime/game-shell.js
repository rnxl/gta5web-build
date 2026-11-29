(function(){
  'use strict';
  function mount(){
    const q=new URLSearchParams(location.search),mode=q.get('mode')==='sandbox'?'sandbox':'story';
    try{localStorage.setItem('gta5web-mode',mode)}catch{}
    const bar=document.createElement('nav');bar.id='game-mode-bar';bar.setAttribute('aria-label','Game mode');
    for(const [value,label] of [['story','Story Mode'],['sandbox','Sandbox']]){
      const link=document.createElement('a'),next=new URLSearchParams(q);
      next.set('mode',value);next.delete('newgame');if(value==='story')next.delete('map');
      link.href='/index.html?'+next;link.textContent=label;
      if(value===mode)link.setAttribute('aria-current','page');bar.append(link);
    }
    const hint=document.createElement('div');hint.id='mouse-capture-hint';hint.setAttribute('role','status');hint.hidden=true;
    document.body.append(bar,hint);
    let ready=false;
    function update(detail={}){
      const locked=document.pointerLockElement===document.getElementById('canvas');
      document.body.classList.toggle('game-mouse-locked',locked);
      hint.hidden=!ready||locked;
      hint.textContent=detail.error||'Click the game to lock the mouse · Esc releases it';
    }
    function worldReady(){
      if(!document.getElementById('loading')){
        ready=true;document.body.classList.add('game-ready');window.StandaloneInput?.controller?.setReady(true);update();observer.disconnect();
      }
    }
    const observer=new MutationObserver(worldReady);observer.observe(document.body,{childList:true});
    window.addEventListener('standalone:controls',e=>update(e.detail));
    window.addEventListener('standalone:input-ready',()=>{if(ready)window.StandaloneInput.controller.setReady(true)});
    document.addEventListener('pointerlockchange',()=>update());worldReady();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
})();
