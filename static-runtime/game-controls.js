/* Native PC key/button mapping into the build's documented WasmInputBlock. */
(function(root){
  'use strict';
  function install({canvas,keys,words:w,text:chars,vk,size,trace=()=>{},window:win=root,document:doc=root.document}){
    const MX=0,MY=1,DX=2,DY=3,DZ=4,BTN=5,FOCUS=6,LOCKED=7,HEAD=8,TAIL=9;
    const buttons=[0,2,1,3,4],held=new Set();
    let ready=false,pending=false,hadLock=false,wheel=0,escapeTimer=0,lockTimer=0;
    const locked=()=>doc.pointerLockElement===canvas;
    const focused=()=>doc.hasFocus()&&doc.visibilityState!=='hidden';
    let menuOpen=false,commandBusy=false,suppressPause=false;
    const interactive=target=>menuOpen||target!==canvas&&!!target?.closest?.('button,a,input,select,textarea,[contenteditable=true]');
    canvas.tabIndex=0;
    function status(message=''){
      canvas.dataset.mouseLocked=String(locked());
      canvas.dataset.inputError=message;
      win.dispatchEvent(new win.CustomEvent('standalone:controls',{detail:{ready,locked:locked(),pending,error:message}}));
    }
    function release(){
      if(escapeTimer)win.clearTimeout(escapeTimer);
      escapeTimer=0;wheel=0;
      held.clear();
      for(let i=0;i<256;i++)Atomics.store(keys,i,0);
      for(const field of [DX,DY,DZ,BTN])Atomics.store(w,field,0);
    }
    function pulseEscape(){
      Atomics.store(keys,vk.Escape||27,0x80);
      escapeTimer=win.setTimeout(()=>{Atomics.store(keys,vk.Escape||27,0);escapeTimer=0},120);
    }
    function finishLock(error=''){
      pending=false;
      if(lockTimer)win.clearTimeout(lockTimer);
      lockTimer=0;status(error);
    }
    async function capture(){
      if(!ready||locked()||pending)return;
      if(typeof canvas.requestPointerLock!=='function'){status('Mouse capture is unavailable in this browser. Open this game in Chrome or Edge.');return;}
      canvas.focus({preventScroll:true});
      Atomics.store(w,FOCUS,1);
      pending=true;status();
      lockTimer=win.setTimeout(()=>finishLock('Click the game again to capture the mouse.'),1800);
      try{
        let result;
        try{result=canvas.requestPointerLock({unadjustedMovement:true});if(result?.then)await result;}
        catch(error){
          if(!['NotSupportedError','TypeError'].includes(error?.name))throw error;
          result=canvas.requestPointerLock();if(result?.then)await result;
        }
        if(locked())finishLock();
      }catch(error){finishLock('Mouse capture was blocked. Open the game in a separate Chrome or Edge tab, then click the game.');trace('pointer lock failed: '+error);}
    }
    win.addEventListener('keydown',e=>{
      if(!ready||!focused()||interactive(e.target))return;
      if(e.code==='F11'||e.code==='F12'||e.code==='F5'||e.metaKey||(e.altKey&&(e.code==='Tab'||e.code==='F4'))||(e.ctrlKey&&e.shiftKey&&(e.code==='KeyI'||e.code==='KeyJ')))return;
      if(e.code==='Escape'&&locked()){doc.exitPointerLock();return;}
      const code=vk[e.code];
      if(!code)return;
      e.preventDefault();
      held.add(e.code);
      Atomics.store(keys,code,0x80);
      if(e.key?.length===1&&!e.ctrlKey&&!e.metaKey){
        const head=Atomics.load(w,HEAD);
        if(((head-Atomics.load(w,TAIL))>>>0)<64){chars[head&63]=e.key.charCodeAt(0);Atomics.store(w,HEAD,(head+1)|0)}
      }else if(e.code==='Backspace'||e.code==='Enter'){
        const head=Atomics.load(w,HEAD);
        if(((head-Atomics.load(w,TAIL))>>>0)<64){chars[head&63]=e.code==='Enter'?13:8;Atomics.store(w,HEAD,(head+1)|0)}
      }
    });
    win.addEventListener('keyup',e=>{
      const code=vk[e.code];
      held.delete(e.code);
      if(code&&!(e.code==='Escape'&&escapeTimer))Atomics.store(keys,code,[...held].some(name=>vk[name]===code)?0x80:0);
    });
    win.addEventListener('focus',()=>Atomics.store(w,FOCUS,ready?1:0));
    function loseFocus(){release();Atomics.store(w,FOCUS,0);if(locked())doc.exitPointerLock();status()}
    win.addEventListener('blur',loseFocus);
    doc.addEventListener('visibilitychange',()=>{if(!focused())loseFocus();else Atomics.store(w,FOCUS,ready?1:0)});
    canvas.addEventListener('mousedown',e=>{
      if(!ready)return;
      e.preventDefault();
      if(!locked()){capture();return;} // Capture click never fires a weapon.
      if(buttons[e.button]!==undefined)Atomics.or(w,BTN,1<<buttons[e.button]);
    });
    win.addEventListener('mouseup',e=>{if(buttons[e.button]!==undefined)Atomics.and(w,BTN,~(1<<buttons[e.button]))});
    canvas.addEventListener('contextmenu',e=>e.preventDefault());
    doc.addEventListener('pointerlockchange',()=>{
      const active=locked(),was=hadLock;
      hadLock=active;release();
      Atomics.store(w,LOCKED,active?1:0);Atomics.store(w,FOCUS,ready&&focused()?1:0);
      if(was&&!active&&focused()&&!suppressPause)pulseEscape();
      suppressPause=false;
      finishLock();trace('pointer lock '+(active?'on':'off'));
    });
    doc.addEventListener('pointerlockerror',()=>{if(pending&&!locked())finishLock('Mouse capture was blocked. Click the game in a separate Chrome or Edge tab.')});
    win.addEventListener('mousemove',e=>{
      if(!ready||!focused())return;
      const [width,height]=size();
      if(locked()){
        const dx=Math.trunc(e.movementX||0),dy=Math.trunc(e.movementY||0);
        Atomics.add(w,DX,dx);Atomics.add(w,DY,dy);
        Atomics.store(w,MX,Math.max(0,Math.min(width-1,Atomics.load(w,MX)+dx)));
        Atomics.store(w,MY,Math.max(0,Math.min(height-1,Atomics.load(w,MY)+dy)));
      }else{
        const r=canvas.getBoundingClientRect();
        Atomics.store(w,MX,Math.max(0,Math.min(width-1,Math.round((e.clientX-r.left)*width/r.width))));
        Atomics.store(w,MY,Math.max(0,Math.min(height-1,Math.round((e.clientY-r.top)*height/r.height))));
      }
    });
    win.addEventListener('wheel',e=>{
      if(!ready||!locked()||interactive(e.target))return;
      e.preventDefault();wheel+=-e.deltaY/(e.deltaMode===0?100:e.deltaMode===1?3:1);
      const n=Math.trunc(wheel);if(n){wheel-=n;Atomics.add(w,DZ,n)}
    },{passive:false});
    const delay=ms=>new Promise(resolve=>win.setTimeout(resolve,ms));
    async function sendCheat(code){
      if(!ready)throw new Error('Wait for the game to finish loading.');
      if(commandBusy)throw new Error('A game command is still being entered.');
      if(!/^[A-Z]{3,24}$/.test(code))throw new Error('Invalid game cheat code.');
      commandBusy=true;
      try{
        release();canvas.focus({preventScroll:true});Atomics.store(w,FOCUS,1);
        const tap=async key=>{
          if(!focused())throw new Error('Game lost focus; command cancelled.');
          if(key===(vk.Enter||13)){
            const head=Atomics.load(w,HEAD);
            if(((head-Atomics.load(w,TAIL))>>>0)>=64)throw new Error('The game text queue is busy. Try again.');
            chars[head&63]=13;Atomics.store(w,HEAD,(head+1)|0);
          }
          Atomics.store(keys,key,0x80);await delay(140);Atomics.store(keys,key,0);await delay(140);
          if(!focused())throw new Error('Game lost focus; command cancelled.');
        };
        await tap(vk.Backquote||192);
        for(const char of code){
          const head=Atomics.load(w,HEAD),tail=Atomics.load(w,TAIL),key=char.charCodeAt(0);
          if(((head-tail)>>>0)>=64)throw new Error('The game text queue is busy. Try again.');
          // Native cheat entry polls physical keys as well as the text ring.
          // Pace every press/release so repeated letters survive engine frames.
          Atomics.store(keys,key,0x80);chars[head&63]=key;Atomics.store(w,HEAD,(head+1)|0);
          await delay(140);Atomics.store(keys,key,0);await delay(140);
          if(!focused())throw new Error('Game lost focus; command cancelled.');
        }
        await tap(vk.Enter||13);
      }finally{for(const char of code)Atomics.store(keys,char.charCodeAt(0),0);Atomics.store(keys,vk.Backquote||192,0);Atomics.store(keys,vk.Enter||13,0);commandBusy=false}
    }
    let driveGeneration=0;
    async function testDrive(codes,durationMs){
      if(!ready||!focused()||menuOpen)throw Error('Wait for the world, close the mod menu and keep this tab focused.');
      if(commandBusy)throw Error('An input command is already running.');
      if(!Array.isArray(codes)||!codes.length||!codes.every(code=>['KeyW','KeyA','KeyS','KeyD','Space'].includes(code))||!Number.isFinite(durationMs)||durationMs<1||durationMs>30000)throw Error('Invalid diagnostic drive input.');
      const generation=++driveGeneration,start=performance.now();commandBusy=true;
      try{
        release();canvas.focus({preventScroll:true});Atomics.store(w,FOCUS,1);
        for(const code of codes){held.add(code);Atomics.store(keys,vk[code],0x80)}
        while(performance.now()-start<durationMs){
          if(generation!==driveGeneration||!ready||!focused()||menuOpen)throw Error('Driving test stopped because controls or focus changed.');
          await delay(Math.min(50,durationMs-(performance.now()-start)));
        }
        return {elapsedMs:performance.now()-start,codes:codes.slice()};
      }finally{release();commandBusy=false}
    }
    function stopTestDrive(){driveGeneration++;release()}
    const api={capture,release,sendCheat,testDrive,stopTestDrive,setMenuOpen(value){menuOpen=!!value;release();if(menuOpen&&locked()){suppressPause=true;doc.exitPointerLock()}},setReady(value){ready=!!value;Atomics.store(w,FOCUS,ready&&focused()?1:0);status()},locked};
    status();return api;
  }
  const api={install,controller:null};
  if(typeof module!=='undefined')module.exports=api;
  if(root)root.StandaloneInput=api;
})(typeof window!=='undefined'?window:globalThis);
