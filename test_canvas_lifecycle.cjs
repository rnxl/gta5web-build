const {test}=require('node:test'),assert=require('node:assert/strict');
const {renderSize,fit,install}=require('./static-runtime/canvas-lifecycle.js');
class Element{
  constructor(tag){this.tag=tag;this.children=[];this.style={};this.dataset={};this.listeners={};this.textContent='';this.hidden=false;this.classes=new Set();this.classList={contains:n=>this.classes.has(n)}}
  append(...nodes){this.children.push(...nodes)}
  setAttribute(k,v){this[k]=v}
  addEventListener(k,fn){(this.listeners[k]??=[]).push(fn)}
  querySelector(selector){for(const e of this.children){if(selector[0]==='#'?e.id===selector.slice(1):e.tag===selector)return e;const found=e.querySelector(selector);if(found)return found}return null}
  click(){for(const fn of this.listeners.click||[])fn({target:this})}
}
function environment({diagnostics=false,ready=true}={}){
  let time=0,blob;const body=new Element('body'),head=new Element('head'),docEvents={},winEvents={},channels=[],input={ready:true,releases:0,release(){this.releases++},setReady(value){this.ready=value;fire('standalone:controls',{detail:{ready:value}})}};
  if(ready)body.classes.add('game-ready');
  const doc={body,head,readyState:'complete',visibilityState:'visible',pointerLockElement:{},exits:0,exitPointerLock(){this.exits++;this.pointerLockElement=null},createElement:tag=>new Element(tag),addEventListener:(type,fn)=>(docEvents[type]??=[]).push(fn)};
  const fire=(type,event={})=>{for(const fn of winEvents[type]||[])fn(event)};
  const win={document:doc,location:{pathname:'/play.html',search:diagnostics?'?diagnostics=1':'',href:'http://localhost/play.html',origin:'http://localhost',reload(){this.reloaded=true},replace(url){this.replaced=url}},
    StandaloneSession:'test-session',StandaloneInput:{controller:input},StandaloneMemoryMonitor:{snapshot:()=>({linearMiB:3072})},
    addEventListener:(type,fn)=>(winEvents[type]??=[]).push(fn),BroadcastChannel:class{constructor(name){this.name=name;channels.push(this)}postMessage(data){this.sent=data}close(){this.closed=true}},
    setInterval:()=>1,clearInterval:()=>{},setTimeout:fn=>fn(),Blob,URL:{createObjectURL:b=>{blob=b;return 'blob:fixture'},revokeObjectURL:()=>{}}
  };
  const api=install({window:win,document:doc,now:()=>time,autoTick:false,startupTimeoutMs:100,frameTimeoutMs:100});
  return {win,doc,input,api,channels,advance:n=>time+=n,fire,docFire:type=>{for(const fn of docEvents[type]||[])fn({})},memory:data=>channels.find(c=>c.name==='game-memory-test-session').onmessage({data}),blob:()=>blob};
}
test('invalid or excessive backing sizes are clamped and CSS fitting never clears canvas backing storage',()=>{
  assert.deepEqual(renderSize([0,0]),[1280,720]);assert.deepEqual(renderSize([Infinity,3]),[1280,720]);assert.deepEqual(renderSize([1600,900],{maxWidth:1280,maxHeight:720}),[1280,720]);
  const large=renderSize([3840,2160]);assert.ok(large[0]*large[1]<=4*1048576);assert.equal(large[0]%2,0);assert.equal(large[1]%2,0);assert.ok(Math.abs(large[0]/large[1]-16/9)<0.002);
  const canvas={style:{},set width(v){throw Error('backing clear')},set height(v){throw Error('backing clear')}};
  assert.equal(fit(canvas,[1280,720],{width:800,height:600}),true);assert.equal(canvas.style.width,'800px');const previous={...canvas.style};
  assert.equal(fit(canvas,[1280,720],{width:0,height:0}),false);assert.deepEqual(canvas.style,previous);assert.equal(fit(canvas,[0,720],{width:800,height:600}),false);
});
test('fatal renderer faults release held controls and pointer capture and stay fatal after later frame messages',()=>{
  const e=environment();e.api.receive({source:'gpu',kind:'device-lost',severity:'error',message:'device lost',recovery:'reload',gpuHealth:{fatal:true}});
  assert.equal(e.input.ready,false);assert.ok(e.input.releases);assert.equal(e.doc.exits,1);assert.equal(e.doc.body.dataset.runtimeFault,'active');
  e.api.receive({source:'gpu',kind:'frame-recovered',severity:'info'});e.memory({fps:60,presentation:{published:3}});assert.equal(e.input.ready,false);assert.equal(e.api.snapshot().faults.length,1);
  e.input.setReady(true);assert.equal(e.input.ready,false);
});
test('explicit next-complete-frame recovery clears a recoverable fault and re-enables normal controls',()=>{
  const e=environment();e.api.receive({source:'presentation',kind:'frame-stalled',severity:'error',message:'waiting'});assert.equal(e.input.ready,false);
  e.api.receive({source:'presentation',kind:'frame-restored',severity:'info',message:'complete frame'});assert.equal(e.api.snapshot().faults.length,0);assert.equal(e.input.ready,true);assert.equal(e.doc.body.dataset.runtimeFault,'none');
});

test('unused shader diagnostics remain visible in evidence without disabling player input',()=>{
  const e=environment();e.api.receive({source:'presentation',kind:'unsupported-shader',severity:'info',message:'Unused shader translation unavailable'});
  assert.equal(e.input.ready,true);assert.equal(e.input.releases,0);assert.equal(e.api.snapshot().faults.length,0);
  assert.equal(e.api.snapshot().events.at(-1).kind,'unsupported-shader');
});
test('startup watchdog follows percentage/byte advancement and does not accept mixer log heartbeats as progress',()=>{
  const e=environment({ready:false});e.api.engine({ch:'game-progress',msg:{pct:66,label:'Loading audio metadata'}});e.advance(101);e.api.engine({ch:'game-log',msg:'mixer still running'});e.api.check();
  assert.equal(e.api.snapshot().faults[0].kind,'startup-stalled');assert.match(e.api.snapshot().faults[0].message,/Loading audio metadata/);
  e.api.engine({ch:'game-progress',msg:{pct:67}});assert.equal(e.api.snapshot().faults.length,0);assert.equal(e.doc.body.dataset.runtimeFault,'none');
});
test('attempted-frame FPS cannot hide a publishing stall once accepted-frame counters exist',()=>{
  const e=environment();e.api.check();e.memory({presentation:{published:1}});e.advance(70);e.memory({fps:60});e.advance(40);e.api.check();assert.equal(e.api.snapshot().faults[0].kind,'frame-stalled');
  e.memory({presentation:{published:2}});assert.equal(e.api.snapshot().faults.length,0);assert.equal(e.input.ready,true);
});
test('hidden-tab time and visibility resume receive a grace period without falsifying pause state',()=>{
  const e=environment();e.api.check();e.doc.visibilityState='hidden';e.advance(1000);e.api.check();assert.equal(e.api.snapshot().faults.length,0);
  e.doc.visibilityState='visible';e.docFire('visibilitychange');e.api.check();assert.equal(e.api.snapshot().faults.length,0);
});
test('diagnostic failure controls are opt-in and local download contains bounded evidence without network posting',async()=>{
  assert.equal(environment().doc.body.querySelector('#runtime-diagnostics'),null);
  const e=environment({diagnostics:true}),panel=e.doc.body.querySelector('#runtime-diagnostics');assert.ok(panel);
  panel.children.find(n=>n.textContent==='Simulate GPU device loss').click();assert.deepEqual(e.channels.find(c=>c.name==='game-diagnostics-test-session').sent,{command:'simulate-device-loss'});
  for(let i=0;i<100;i++)e.api.receive({source:'presentation',kind:'diagnostic-applied',severity:'info',diagnostic:'hold-next-frame',message:'verified '+i});
  panel.children.find(n=>n.textContent==='Download diagnostics').click();const report=JSON.parse(await e.blob().text());assert.equal(report.events.length,64);assert.equal(report.memory.linearMiB,3072);
  assert.match(panel.querySelector('p').textContent,/hold-next-frame/);
});
test('local diagnostic metrics are bounded even for oversized producer payloads',()=>{
  const e=environment();for(let i=0;i<100;i++)e.memory({['field'+i]:{list:Array(1000).fill('x'.repeat(10000))}});
  const report=e.api.snapshot();assert.equal(Object.keys(report.metrics).length,64);assert.ok(JSON.stringify(report).length<400000);
});
