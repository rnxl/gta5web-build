const {test}=require('node:test'),assert=require('node:assert/strict');
const {install,storageKey}=require('./static-runtime/game-audio.js');
class Target{
  constructor(){this.listeners=new Map()}
  addEventListener(type,fn){if(!this.listeners.has(type))this.listeners.set(type,[]);this.listeners.get(type).push(fn)}
  fire(type,data={}){for(const fn of this.listeners.get(type)||[])fn({target:this,...data})}
}
class Element extends Target{
  constructor(tag){super();this.tag=tag;this.children=[];this.dataset={};this.style={cssText:''}}
  append(...items){for(const item of items){item.parent=this;this.children.push(item)}}
  setAttribute(name,value){this[name]=value}
  find(id){if(this.id===id)return this;for(const child of this.children){const found=child.find(id);if(found)return found}return null}
  querySelectorAll(tag){return this.children.filter(child=>child.tag===tag)}
}
function environment({search='',saved,blocked=false,loading=false,bar=true}={}){
  const values=new Map();if(saved!==undefined)values.set(storageKey,saved);
  const storage={getItem(key){if(blocked)throw Error('blocked');return values.get(key)??null},setItem(key,value){if(blocked)throw Error('blocked');values.set(key,value)}};
  const doc=new Target();doc.readyState=loading?'loading':'complete';doc.body=new Element('body');doc.createElement=tag=>new Element(tag);doc.getElementById=id=>doc.body.find(id);
  if(bar){const nav=new Element('nav');nav.id='game-mode-bar';const story=new Element('a');story.href='http://localhost:8080/index.html?mode=story'+(search?'&'+search.replace(/^\?/, ''):'');nav.append(story);doc.body.append(nav)}
  const win=new Target();win.document=doc;win.localStorage=storage;win.location={search,href:'http://localhost:8080/play.html'+search};
  win.history={state:null,replaceState(state,title,url){win.location.href=url;win.location.search=new URL(url).search}};
  const api=install({window:win});return {api,win,doc,values};
}
function audio(){
  const events=[],ctx={currentTime:7,destination:{name:'destination'},createGain(){
    events.push('createGain');const gain={gain:{value:1,cancelScheduledValues(at){events.push(['cancel',at])},setValueAtTime(value,at){events.push(['gain',value,at]);this.value=value}},connect(dest){events.push(['gain-connect',this.gain.value,dest])}};return gain;
  }},node={connect(gain){events.push(['node-connect',gain.gain.value])},disconnect(){throw Error('Worklet must remain connected')}};
  return {ctx,node,events};
}
test('normal first launch retains sound, saved mute beats a stale muted=0 link',()=>{
  assert.equal(environment().api.snapshot().muted,false);
  assert.equal(environment({saved:'1'}).api.snapshot().muted,true);
  assert.equal(environment({search:'?muted=0',saved:'1'}).api.snapshot().muted,true);
});
test('muted=1 persists and stays muted after reload or Story/Sandbox mode changes',()=>{
  const e=environment({search:'?mode=sandbox&muted=1',saved:'0'});
  assert.equal(e.api.snapshot().muted,true);assert.equal(e.values.get(storageKey),'1');
  for(const search of ['?mode=story','?mode=sandbox','?mode=story&muted=0'])assert.equal(environment({search,saved:e.values.get(storageKey)}).api.snapshot().muted,true);
});
test('zero gain is installed before either connection; worklet and native ring are never stopped',()=>{
  const e=environment({search:'?muted=1'}),a=audio(),gain=e.api.connect(a.ctx,a.node);
  assert.equal(gain.gain.value,0);assert.deepEqual(a.events.map(x=>Array.isArray(x)?x[0]:x),['createGain','cancel','gain','gain-connect','node-connect']);
  assert.deepEqual(a.events.at(-1),['node-connect',0]);assert.equal(e.api.snapshot().connected,1);
  assert.equal(e.api.connect(a.ctx,a.node),gain);assert.equal(a.events.length,5);
  e.win.fire('pageshow');e.win.fire('pointerdown');e.win.fire('keydown');e.doc.fire('visibilitychange');assert.equal(gain.gain.value,0);
});
test('visible checkbox explicitly toggles gain, saved preference, current URL and mode links',()=>{
  const e=environment({search:'?mode=sandbox&muted=1'}),a=audio(),gain=e.api.connect(a.ctx,a.node);
  const setting=e.doc.getElementById('game-audio-setting'),box=setting.children[0],status=e.doc.getElementById('game-audio-status');
  assert.equal(setting.parent.id,'game-mode-bar');assert.equal(box.checked,true);assert.equal(status.textContent,'Sound muted');
  box.checked=false;box.fire('change');assert.equal(gain.gain.value,1);assert.equal(e.values.get(storageKey),'0');assert.equal(status.textContent,'Sound on');
  assert.equal(new URL(e.win.location.href).searchParams.get('muted'),'0');assert.equal(new URL(setting.parent.children[0].href).searchParams.get('muted'),'0');
  box.checked=true;box.fire('change');assert.equal(gain.gain.value,0);assert.equal(e.values.get(storageKey),'1');assert.equal(e.doc.body.dataset.gameAudio,'muted');
});
test('blocked storage still respects mute URL and explicit changes persist through URL',()=>{
  const e=environment({search:'?muted=1',blocked:true});assert.equal(e.api.snapshot().muted,true);
  assert.doesNotThrow(()=>e.api.setMuted(true));assert.equal(new URL(e.win.location.href).searchParams.get('muted'),'1');
  assert.equal(environment({search:new URL(e.win.location.href).search,blocked:true}).api.snapshot().muted,true);
});
test('storage events can mute but cannot automatically unmute this page',()=>{
  const e=environment(),a=audio(),gain=e.api.connect(a.ctx,a.node);assert.equal(gain.gain.value,1);
  e.win.fire('storage',{key:storageKey,newValue:'1'});assert.equal(gain.gain.value,0);
  e.win.fire('storage',{key:storageKey,newValue:'0'});assert.equal(gain.gain.value,0);
});
test('loading mount waits for the mode bar and installation is idempotent',()=>{
  const e=environment({loading:true,bar:false,search:'?muted=1'});assert.equal(e.doc.getElementById('game-audio-setting'),null);
  const nav=new Element('nav');nav.id='game-mode-bar';e.doc.body.append(nav);e.doc.fire('DOMContentLoaded');
  assert.equal(e.doc.getElementById('game-audio-setting').parent,nav);assert.equal(install({window:e.win}),e.api);
  assert.equal(e.win.listeners.get('storage').length,1);assert.throws(()=>e.api.setMuted('0'),/boolean/);
});
