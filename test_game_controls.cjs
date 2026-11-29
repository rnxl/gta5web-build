const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs');
const {install}=require('./static-runtime/game-controls.js');
const performance=require('./static-runtime/game-performance.js');
class Target{
  constructor(){this.events={};this.dataset={}}
  addEventListener(name,fn){(this.events[name]??=[]).push(fn)}
  dispatchEvent(e){for(const fn of this.events[e.type]||[])fn(e)}
  emit(type,fields={}){this.dispatchEvent({type,target:this,preventDefault(){this.prevented=true},...fields})}
}
function harness(kind='promise'){
  const win=new Target(),doc=new Target(),canvas=new Target();
  doc.focused=true;doc.visibilityState='visible';doc.hasFocus=()=>doc.focused;doc.pointerLockElement=null;
  doc.exitPointerLock=()=>{doc.pointerLockElement=null;doc.emit('pointerlockchange')};
  win.CustomEvent=class{constructor(type,options){this.type=type;this.detail=options.detail}};
  win.setTimeout=setTimeout;win.clearTimeout=clearTimeout;
  canvas.focus=()=>{doc.focused=true};canvas.getBoundingClientRect=()=>({left:0,top:0,width:100,height:100});
  const calls=[];
  canvas.requestPointerLock=options=>{
    calls.push(options);
    if(kind==='fallback'&&options)return Promise.reject(Object.assign(Error('raw unavailable'),{name:'NotSupportedError'}));
    if(kind==='blocked')return Promise.reject(Object.assign(Error('no activation'),{name:'NotAllowedError'}));
    if(kind==='legacy'){setImmediate(()=>{doc.pointerLockElement=canvas;doc.emit('pointerlockchange')});return;}
    doc.pointerLockElement=canvas;doc.emit('pointerlockchange');return Promise.resolve();
  };
  const memory=new SharedArrayBuffer(1024),keys=new Uint8Array(memory,0,256),words=new Int32Array(memory,256,10),text=new Uint16Array(memory,296,64);
  const vk={KeyW:87,KeyA:65,KeyI:73,Numpad8:104,ShiftLeft:16,ShiftRight:16,AltLeft:18,Escape:27,Space:32,Enter:13};
  const api=install({canvas,keys,words,text,vk,size:()=>[100,100],window:win,document:doc});
  return{win,doc,canvas,keys,words,text,vk,api,calls,key:(type,code,key,extra={})=>win.emit(type,{target:canvas,code,key,repeat:false,...extra})};
}
test('native movement, modifiers and keyup are forwarded without flight remaps',()=>{
  const h=harness();h.api.setReady(true);
  h.key('keydown','KeyW','w');h.key('keydown','ShiftLeft','Shift');h.key('keydown','AltLeft','Alt',{altKey:true});
  assert.equal(h.keys[87],128);assert.equal(h.keys[16],128);assert.equal(h.keys[18],128);
  h.key('keydown','KeyI','i');assert.equal(h.keys[73],128);assert.equal(h.keys[104],0);
  h.key('keyup','KeyW','w');assert.equal(h.keys[87],0);
});

test('diagnostic driving sends bounded native control holds and releases them on completion',async()=>{
  const h=harness();h.api.setReady(true);const run=h.api.testDrive(['KeyW','KeyA'],70);
  assert.equal(h.keys[87],128);assert.equal(h.keys[65],128);const result=await run;
  assert.ok(result.elapsedMs>=60);assert.equal(h.keys[87],0);assert.equal(h.keys[65],0);
  await assert.rejects(h.api.testDrive(['KeyW'],31000),/Invalid/);
});

test('diagnostic driving cancels and releases keys on fatal readiness loss or manual stop',async()=>{
  const h=harness();h.api.setReady(true);const run=h.api.testDrive(['KeyW'],500);h.api.setReady(false);
  await assert.rejects(run,/stopped/);assert.equal(h.keys[87],0);
  h.api.setReady(true);const again=h.api.testDrive(['KeyW'],500);h.api.stopTestDrive();
  assert.equal(h.keys[87],0);await assert.rejects(again,/stopped/);
});
test('both physical Shift keys keep the shared native modifier held',()=>{
  const h=harness();h.api.setReady(true);h.key('keydown','ShiftLeft','Shift');h.key('keydown','ShiftRight','Shift');h.key('keyup','ShiftLeft','Shift');
  assert.equal(h.keys[16],128);h.key('keyup','ShiftRight','Shift');assert.equal(h.keys[16],0);
});
test('unlocked pointer updates menu position without rotating the camera',()=>{
  const h=harness();h.api.setReady(true);h.win.emit('mousemove',{clientX:40,clientY:50,movementX:30,movementY:20});
  assert.equal(h.words[0],40);assert.equal(h.words[1],50);assert.equal(h.words[2],0);assert.equal(h.words[3],0);
});
test('captured mouse sends relative deltas beyond the viewport edge',async()=>{
  const h=harness();h.api.setReady(true);await h.api.capture();
  h.win.emit('mousemove',{movementX:500,movementY:-150});
  assert.equal(h.words[7],1);assert.equal(h.words[2],500);assert.equal(h.words[3],-150);assert.equal(h.words[0],99);
});
test('legacy void-returning Pointer Lock API still captures the mouse',async()=>{
  const h=harness('legacy');h.api.setReady(true);await h.api.capture();await new Promise(setImmediate);
  assert.equal(h.doc.pointerLockElement,h.canvas);assert.equal(h.words[7],1);assert.equal(h.canvas.dataset.inputError,'');
});
test('unsupported raw input falls back to normal pointer capture',async()=>{
  const h=harness('fallback');h.api.setReady(true);await h.api.capture();assert.equal(h.calls.length,2);assert.equal(h.calls[1],undefined);assert.equal(h.words[7],1);
});
test('failed capture reports the browser rejection instead of faking a lock',async()=>{
  const h=harness('blocked');h.api.setReady(true);await h.api.capture();assert.equal(h.words[7],0);assert.match(h.canvas.dataset.inputError,/blocked/);
});
test('the initial capture click does not fire; captured buttons use native ordering',async()=>{
  const h=harness();h.api.setReady(true);h.canvas.emit('mousedown',{button:0});await new Promise(setImmediate);assert.equal(h.words[5],0);
  h.canvas.emit('mousedown',{button:2});assert.equal(h.words[5],2);h.canvas.emit('mousedown',{button:0});assert.equal(h.words[5],3);
  h.win.emit('mouseup',{button:2});assert.equal(h.words[5],1);h.win.emit('mouseup',{button:0});assert.equal(h.words[5],0);
});
test('losing focus releases movement, firing, deltas and the cursor',async()=>{
  const h=harness();h.api.setReady(true);await h.api.capture();h.key('keydown','KeyW','w');h.canvas.emit('mousedown',{button:0});h.win.emit('mousemove',{movementX:9,movementY:7});
  h.doc.focused=false;h.win.emit('blur');assert.equal(h.keys[87],0);assert.equal(h.words[5],0);assert.equal(h.words[2],0);assert.equal(h.words[6],0);assert.equal(h.words[7],0);
});
test('Escape releases capture and produces one native pause-key pulse',async()=>{
  const h=harness();h.api.setReady(true);await h.api.capture();h.key('keydown','Escape','Escape');assert.equal(h.words[7],0);assert.equal(h.keys[27],128);
  await new Promise(r=>setTimeout(r,150));assert.equal(h.keys[27],0);
});
test('controls wait for the world and do not steal mode-link keystrokes',async()=>{
  const h=harness();await h.api.capture();assert.equal(h.calls.length,0);h.key('keydown','KeyW','w');assert.equal(h.keys[87],0);
  h.api.setReady(true);h.win.emit('keydown',{code:'KeyW',key:'w',target:{closest:()=>({})}});assert.equal(h.keys[87],0);
});
test('mouse wheel changes weapons only while captured',async()=>{
  const h=harness();h.api.setReady(true);h.win.emit('wheel',{target:h.canvas,deltaY:-100,deltaMode:0});assert.equal(h.words[4],0);
  await h.api.capture();h.win.emit('wheel',{target:h.canvas,deltaY:-100,deltaMode:0});assert.equal(h.words[4],1);
});
async function autoLaunch(search='',saved=null){
  const html=fs.readFileSync(__dirname+'/static-runtime/index.html','utf8'),script=html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
  let destination;
  vm.runInNewContext(script,{StandalonePerformance:performance,document:{getElementById:()=>({style:{}})},isSecureContext:true,URLSearchParams,fetch:async()=>({ok:true,json:async()=>({ready:true,total:5954,build:'test'})}),navigator:{gpu:{requestAdapter:async()=>({})},serviceWorker:{controller:{},register:async()=>({update:async()=>{}}),ready:Promise.resolve()}},localStorage:{getItem:()=>saved},location:{search,replace:url=>destination=url},setTimeout,clearTimeout});
  await new Promise(setImmediate);return{destination,html};
}
test('startup automatically enters Story Mode without a Start control',async()=>{
  const r=await autoLaunch();assert.match(r.destination,/mode=story/);assert.doesNotMatch(r.html,/<button/);
});
test('explicit Story/Sandbox choices survive automatic startup',async()=>{
  assert.match((await autoLaunch('?mode=story&newgame=1','sandbox')).destination,/mode=story/);
  assert.match((await autoLaunch('?mode=sandbox')).destination,/mode=sandbox/);
});

test('opening the trainer releases capture without opening the native pause menu',async()=>{
  const h=harness();h.api.setReady(true);await h.api.capture();h.key('keydown','KeyW','w');
  h.api.setMenuOpen(true);assert.equal(h.words[7],0);assert.equal(h.keys[87],0);assert.equal(h.keys[27],0);
  h.key('keydown','KeyW','w');assert.equal(h.keys[87],0);h.api.setMenuOpen(false);h.key('keydown','KeyW','w');assert.equal(h.keys[87],128);
});

test('trainer submits a native cheat through the existing key and text input block',async()=>{
  const h=harness();h.api.setReady(true);h.win.setTimeout=(fn)=>setTimeout(fn,0);
  await h.api.sendCheat('TOOLUP');assert.equal(h.words[8],7);assert.equal(h.text[6],13);
  assert.equal(String.fromCharCode(...h.text.subarray(0,6)),'TOOLUP');assert.equal(h.keys[192],0);assert.equal(h.keys[13],0);
});

test('trainer refuses unknown codes, early commands and a full input queue',async()=>{
  const h=harness();await assert.rejects(h.api.sendCheat('TOOLUP'),/finish loading/);h.api.setReady(true);
  await assert.rejects(h.api.sendCheat('arbitrary command'),/Invalid/);h.win.setTimeout=fn=>setTimeout(fn,0);h.words[8]=64;
  await assert.rejects(h.api.sendCheat('TOOLUP'),/queue is busy/);assert.equal(h.keys[192],0);
});
test('trainer paces native key presses for every letter, including repeats',async()=>{
  const h=harness(),observed=[];h.api.setReady(true);h.win.setTimeout=fn=>setTimeout(()=>{for(let i=65;i<=90;i++)if(h.keys[i])observed.push(i);fn()},0);
  await h.api.sendCheat('TOOLUP');assert.equal(String.fromCharCode(...observed),'TOOLUP');
  for(let i=65;i<=90;i++)assert.equal(h.keys[i],0);
});
test('a trainer command cancels on focus loss without leaving a key held',async()=>{
  const h=harness();h.api.setReady(true);h.win.setTimeout=fn=>setTimeout(()=>{h.doc.focused=false;fn()},0);
  await assert.rejects(h.api.sendCheat('TOOLUP'),/lost focus/);assert.equal(h.keys[192],0);assert.equal(h.keys[13],0);assert.equal(h.words[8],0);
});
