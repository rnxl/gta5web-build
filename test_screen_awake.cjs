const {test}=require('node:test'),assert=require('node:assert/strict');
const {install,storageKey}=require('./static-runtime/screen-awake.js');

class Target{
  constructor(){this.listeners=new Map()}
  addEventListener(type,fn){if(!this.listeners.has(type))this.listeners.set(type,new Set());this.listeners.get(type).add(fn)}
  removeEventListener(type,fn){this.listeners.get(type)?.delete(fn)}
  fire(type,data={}){for(const fn of [...this.listeners.get(type)||[]])fn({type,target:this,...data})}
}
class Element extends Target{
  constructor(tag){super();this.tag=tag;this.children=[];this.dataset={};this.textContent=''}
  append(...items){for(const item of items){item.parent=this;this.children.push(item)}}
  setAttribute(key,value){this[key]=value}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(item=>item!==this)}
  find(id){if(this.id===id)return this;for(const item of this.children){const found=item.find(id);if(found)return found}return null}
}
class Lock extends Target{
  constructor(){super();this.released=false;this.releaseCalls=0}
  release(){this.releaseCalls++;this.systemRelease();return Promise.resolve()}
  systemRelease(){if(this.released)return;this.released=true;this.fire('release')}
}
const flush=async()=>{for(let i=0;i<16;i++)await Promise.resolve()};
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
function environment({visible=true,loading=false,supported=true,saved,storageBlocked=false,bar=true,request}={}){
  let time=0,nextTimer=1;const timers=new Map(),calls=[],events=[],savedValues=new Map();
  if(saved!==undefined)savedValues.set(storageKey,saved);
  const storage={getItem(key){if(storageBlocked)throw Error('storage blocked');return savedValues.get(key)??null},setItem(key,value){if(storageBlocked)throw Error('storage blocked');savedValues.set(key,value)}};
  const doc=new Target();Object.assign(doc,{visibilityState:visible?'visible':'hidden',readyState:loading?'loading':'complete',body:new Element('body'),head:new Element('head'),createElement:tag=>new Element(tag)});
  doc.getElementById=id=>doc.body.find(id)||doc.head.find(id);
  if(bar){const nav=new Element('nav');nav.id='game-mode-bar';doc.body.append(nav)}
  const nav=supported?{wakeLock:{request(type){calls.push({type,at:time});return request?request(calls.length):Promise.resolve(new Lock())}}}:{};
  const win=new Target();Object.assign(win,{document:doc,navigator:nav,localStorage:storage,StandaloneRuntimeHealth:{receive:event=>events.push(event)}});
  const setTimeout=(fn,delay)=>{const id=nextTimer++;timers.set(id,{at:time+delay,fn});return id};
  const clearTimeout=id=>timers.delete(id);
  const api=install({window:win,document:doc,navigator:nav,storage,now:()=>time,setTimeout,clearTimeout});
  async function advance(ms){
    const end=time+ms;
    for(;;){const next=[...timers.entries()].filter(([,timer])=>timer.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;time=next[1].at;timers.delete(next[0]);next[1].fn();await flush()}
    time=end;await flush();
  }
  return {api,win,doc,nav,calls,events,savedValues,timers,advance,async visibility(value){doc.visibilityState=value;doc.fire('visibilitychange');await flush()}};
}

test('requests a screen lock during visible loading and mounts preference/status when the DOM becomes ready',async()=>{
  const lock=new Lock(),e=environment({loading:true,request:()=>Promise.resolve(lock)});
  await flush();assert.deepEqual(e.calls,[{type:'screen',at:0}]);assert.equal(e.api.snapshot().status,'held');
  assert.equal(e.doc.getElementById('screen-awake-setting'),null);
  e.doc.readyState='interactive';e.doc.fire('DOMContentLoaded');
  const setting=e.doc.getElementById('screen-awake-setting'),label=setting.children[0];
  assert.equal(setting.parent.id,'game-mode-bar');assert.equal(label.children[1].textContent,'Keep screen awake while playing');assert.equal(label.children[0].checked,true);
  assert.equal(setting.dataset.wakeLockStatus,'held');assert.equal(e.doc.body.dataset.screenWakeLock,'held');
  assert.match(e.doc.getElementById('screen-awake-status').textContent,/held/);
  assert.ok(e.events.every(event=>event.severity==='info'));
});

test('duplicate events and installation coalesce one pending acquisition',async()=>{
  const pending=deferred(),e=environment({request:()=>pending.promise});
  await flush();for(let i=0;i<20;i++){e.doc.fire('visibilitychange');e.win.fire('pageshow');e.api.refresh()}
  await flush();assert.equal(e.calls.length,1);assert.equal(e.api.snapshot().pending,true);
  assert.equal(install({window:e.win}),e.api);pending.resolve(new Lock());await flush();assert.equal(e.api.snapshot().held,true);
});

test('hiding releases the held lock and a rapid return observes the request cooldown',async()=>{
  const locks=[];const e=environment({request:()=>{const lock=new Lock();locks.push(lock);return Promise.resolve(lock)}});
  await flush();await e.visibility('hidden');assert.equal(locks[0].releaseCalls,1);assert.equal(e.api.snapshot().status,'released');assert.equal(e.timers.size,0);
  await e.visibility('visible');assert.equal(e.calls.length,1);assert.equal(e.timers.size,1);
  await e.advance(9999);assert.equal(e.calls.length,1);await e.advance(1);assert.equal(e.calls.length,2);assert.equal(e.api.snapshot().status,'held');
});

test('pagehide releases and pageshow reacquires for a restored page without a request storm',async()=>{
  const e=environment();await flush();e.win.fire('pagehide',{persisted:true});await flush();
  assert.equal(e.api.snapshot().active,false);assert.equal(e.api.snapshot().held,false);
  await e.advance(20000);assert.equal(e.calls.length,1);
  e.win.fire('pageshow',{persisted:true});await flush();assert.equal(e.calls.length,2);assert.equal(e.api.snapshot().held,true);
});

test('an acquisition that resolves after hidden or disabled is immediately released',async()=>{
  for(const action of ['hide','disable','destroy']){
    const pending=deferred(),lock=new Lock(),e=environment({request:()=>pending.promise});await flush();
    if(action==='hide')await e.visibility('hidden');else if(action==='disable')e.api.setEnabled(false);else e.api.destroy();
    pending.resolve(lock);await flush();assert.equal(lock.releaseCalls,1,action);assert.equal(e.api.snapshot().held,false,action);assert.equal(e.api.snapshot().pending,false,action);
    assert.equal(e.calls.length,1);assert.equal(e.timers.size,0);
  }
});

test('hidden-visible races cannot keep a stale acquisition and still reacquire once eligible',async()=>{
  const pending=deferred(),stale=new Lock();const e=environment({request:number=>number===1?pending.promise:Promise.resolve(new Lock())});await flush();
  await e.visibility('hidden');await e.visibility('visible');pending.resolve(stale);await flush();
  assert.equal(stale.releaseCalls,1);assert.equal(e.calls.length,1);await e.advance(10000);assert.equal(e.calls.length,2);assert.equal(e.api.snapshot().held,true);
});

test('system releases reacquire only while visible and repeated rapid releases are bounded',async()=>{
  const locks=[],e=environment({request:()=>{const lock=new Lock();locks.push(lock);return Promise.resolve(lock)}});await flush();
  locks[0].systemRelease();assert.equal(e.api.snapshot().reason,'system-release');assert.equal(e.calls.length,1);
  await e.advance(10000);assert.equal(e.calls.length,2);locks[1].systemRelease();await e.advance(20000);assert.equal(e.calls.length,3);
  locks[2].systemRelease();await e.advance(600000);assert.equal(e.calls.length,3);assert.equal(e.api.snapshot().reason,'retry-limit');assert.equal(e.api.snapshot().status,'unavailable');
  for(let i=0;i<30;i++){e.doc.fire('visibilitychange');e.win.fire('pageshow')}
  await flush();assert.equal(e.calls.length,3);
  await e.visibility('hidden');await e.visibility('visible');assert.equal(e.calls.length,4);
  locks[3].systemRelease();await e.visibility('hidden');await e.advance(600000);assert.equal(e.calls.length,4);assert.equal(e.timers.size,0);
});

test('a stable hold resets the rapid-release limit',async()=>{
  const locks=[],e=environment({request:()=>{const lock=new Lock();locks.push(lock);return Promise.resolve(lock)}});await flush();
  locks[0].systemRelease();await e.advance(10000);assert.equal(e.api.snapshot().quickReleases,1);
  await e.advance(60000);locks[1].systemRelease();assert.equal(e.api.snapshot().quickReleases,0);await e.advance(10000);assert.equal(e.calls.length,3);
});

test('unsupported and rejected requests remain informational without periodic retries',async()=>{
  const unsupported=environment({supported:false});await flush();assert.equal(unsupported.api.snapshot().status,'unavailable');assert.equal(unsupported.api.snapshot().reason,'unsupported');
  const error=Object.assign(new Error('denied'),{name:'NotAllowedError'}),e=environment({request:()=>Promise.reject(error)});await flush();
  assert.equal(e.api.snapshot().reason,'rejected');assert.equal(e.doc.body.dataset.screenWakeLock,'unavailable');assert.match(e.doc.getElementById('screen-awake-status').textContent,/NotAllowedError/);
  await e.advance(600000);assert.equal(e.calls.length,1);assert.equal(e.timers.size,0);assert.ok(e.events.every(event=>event.severity==='info'&&!event.fatal));
  await e.visibility('hidden');await e.visibility('visible');assert.equal(e.calls.length,2);
});

test('synchronous request failures are handled and already-released sentinels cannot busy-loop',async()=>{
  const failed=environment({request:()=>{throw Object.assign(new Error('denied'),{name:'SecurityError'})}});await flush();
  assert.equal(failed.api.snapshot().reason,'rejected');await failed.advance(600000);assert.equal(failed.calls.length,1);
  const e=environment({request:()=>{const lock=new Lock();lock.released=true;return Promise.resolve(lock)}});await flush();
  assert.equal(e.calls.length,1);await e.advance(10000);assert.equal(e.calls.length,2);await e.advance(20000);assert.equal(e.calls.length,3);
  assert.equal(e.api.snapshot().reason,'retry-limit');await e.advance(600000);assert.equal(e.calls.length,3);assert.equal(e.timers.size,0);
});

test('preference checkbox persists, releases on opt-out and restores the opted-out default',async()=>{
  const e=environment({saved:'0'});await flush();assert.equal(e.calls.length,0);assert.equal(e.api.snapshot().enabled,false);
  const checkbox=e.doc.getElementById('screen-awake-setting').children[0].children[0];checkbox.checked=true;checkbox.fire('change');await flush();
  assert.equal(e.savedValues.get(storageKey),'1');assert.equal(e.calls.length,1);assert.equal(e.api.snapshot().held,true);
  checkbox.checked=false;checkbox.fire('change');await flush();assert.equal(e.savedValues.get(storageKey),'0');assert.equal(e.api.snapshot().held,false);assert.equal(e.api.snapshot().reason,'disabled');
  await e.visibility('hidden');await e.visibility('visible');await e.advance(600000);assert.equal(e.calls.length,1);
  const restored=environment({saved:e.savedValues.get(storageKey)});await flush();assert.equal(restored.calls.length,0);
});

test('blocked storage and missing mode bar preserve a usable page-scoped setting',async()=>{
  const e=environment({storageBlocked:true,bar:false});await flush();assert.equal(e.api.snapshot().held,true);
  const setting=e.doc.getElementById('screen-awake-setting');assert.equal(setting.parent,e.doc.body);assert.equal(setting.className,'screen-awake-floating');
  assert.doesNotThrow(()=>e.api.setEnabled(false));await flush();assert.equal(e.api.snapshot().held,false);
});

test('destroy cancels retries and listeners and releases the held lock without re-acquiring',async()=>{
  const lock=new Lock(),e=environment({request:()=>Promise.resolve(lock)});await flush();e.api.destroy();await flush();
  assert.equal(lock.releaseCalls,1);assert.equal(e.api.snapshot().active,false);assert.equal(e.doc.getElementById('screen-awake-setting'),null);
  e.win.fire('pageshow');e.doc.fire('visibilitychange');await e.advance(600000);assert.equal(e.calls.length,1);assert.equal(e.timers.size,0);
});
