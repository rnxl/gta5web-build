/* Scope fixtures execute actual adapted worker recipe functions; no GPU starts. */
const {test,before}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{spawnSync}=require('node:child_process');
const helper=require('./static-runtime/pipeline-warmup.js');
let source;
before(()=>{
  const code="from pathlib import Path;from pipeline_warmup_adapter import adapt_pipeline_warmup;print(adapt_pipeline_warmup(Path('standalone/b/d045dd0637/wgpu_worker.js').read_text()))";
  const r=spawnSync(path.join(__dirname,'runtime/python.exe'),['-c',code],{cwd:__dirname,encoding:'utf8',maxBuffer:2*1024*1024,windowsHide:true});
  assert.equal(r.status,0,r.stderr);source=r.stdout;
});
const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve()};
function recipe(id){return {vs:id.toString(16).padStart(16,'0'),ps:'',el:[],st:[],tp:4,sf:'',b:null,d:null,r:null,rt:['rgba8unorm'],n:1,ds:'',ro:0}}
function fixture({low=true,local=[],seed=[],hungOpen=false,hungRead=false,badJson=false,status=200}={}){
  let now=0,nextTimer=1;const timers=new Map(),requests=[],dbs=[],puts=[],logs=[],fetches=[],compiles=[];
  const context={URLSearchParams,AbortController,Promise,Map,Set,Array,Math,Number,JSON,performance:{now:()=>now},
    isNode:false,self:{location:{search:low?'?low=1':'?'},navigator:{hardwareConcurrency:8}},shaderUrl:'/b/pinned/shaders',
    asyncPipelines:true,pipelinesPending:0,
    setTimeout(fn,delay){const id=nextTimer++;timers.set(id,{fn,at:now+delay});return id},clearTimeout(id){timers.delete(id)},
    logLine:line=>logs.push(line),logOnce:(key,line)=>logs.push(line),
    shaderProgram:()=>({}),layoutSlots:()=>[],pipelineDescFor:()=>({desc:{label:'fixture'},vbReq:[]}),
    compileAsync(c,desc,req,done){c.p=null;done()},compileSync(c){c.p=null},
    fetch:async(url,init)=>{fetches.push({url,init});return {ok:status>=200&&status<300,status,json:async()=>{if(badJson)throw Error('Bad JSON');return seed}}},
    indexedDB:{open(){
      const request={};requests.push(request);
      if(!hungOpen)queueMicrotask(()=>open(request));return request;
    }}
  };
  function open(request){
    const db={closed:0,close(){this.closed++},transaction(store,mode){
      const tx={objectStore:()=>({get(){const read={};if(!hungRead)queueMicrotask(()=>{read.result=local;read.onsuccess?.()});return read},put(list,key){puts.push({list,key});queueMicrotask(()=>tx.oncomplete?.())}})};
      return tx;
    }};
    dbs.push(db);request.result=db;request.onsuccess?.();return db;
  }
  vm.createContext(context);vm.runInContext(fs.readFileSync('static-runtime/pipeline-warmup.js','utf8'),context);
  const start=source.indexOf('const contentPipelines ='),end=source.indexOf('// ---- render pass + draw',start);assert(start>=0&&end>start);
  vm.runInContext(source.slice(start,end)+`
globalThis.recipeFixture={load:loadRecipes,save:saveRecipes,step:aheadStep,key:recipeKey,
  state(){return {ahead:aheadList.slice(aheadPos),later:aheadLater.slice(),known:recipesKnown.size,saved:recipesSaved,max:AHEAD_MAX,inflight:aheadInFlight,saving:standaloneRecipeSaving}},
  known(rc){recipesKnown.add(recipeKey(rc))},record(rc){recordRecipe(rc,recipeKey(rc))},
  demand(n){pipelinesPending=aheadInFlight+n},
  finish(){aheadInFlight--;pipelinesPending--},
  stubAhead(failFirst=false){let attempted=false;compileAhead=(rc,key)=>{if(failFirst&&!attempted){attempted=true;throw Error('bad speculative descriptor')}compiles.push(key);aheadInFlight++;pipelinesPending++;return 'done'}},
  failedCompile(rc){shadersByHash.set(rc.vs,{fetched:{text:'fixture'}});const key=recipeKey(rc);compileAhead(rc,key);return contentPipelines.has(key)},
  keepDemand(){contentPipelines.set('demand',{p:'required'})},hasDemand(){return contentPipelines.get('demand')?.p==='required'}
};`,Object.assign(context,{compiles}));
  const api=context.recipeFixture;
  async function advance(ms){
    const end=now+ms;
    for(;;){const next=[...timers].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;now=next[1].at;timers.delete(next[0]);next[1].fn();await flush()}
    now=end;await flush();
  }
  return {api,logs,fetches,compiles,requests,dbs,puts,timers,advance,openLate(){return open(requests[0])}};
}

test('actual loadRecipes admits a ready low seed before hung IndexedDB times out and closes a late-opened database',async()=>{
  const e=fixture({hungOpen:true,seed:Array.from({length:425},(_,i)=>recipe(i+1))});let settled=false;
  const pending=e.api.load().then(x=>{settled=true;return x});await flush();
  assert.equal(e.requests.length,1);assert.equal(e.fetches[0].url,'/b/pinned/shaders/pipelines_low.json');
  assert.equal(e.api.state().ahead.length,128);assert.equal(e.api.state().max,1);assert.equal(settled,false);
  await e.advance(1500);const result=await pending;assert.equal(result.queued,128);assert.match(result.failures[0],/local.*timed out/);
  const db=e.openLate();await flush();assert.equal(db.closed,1);assert.equal(e.api.state().ahead.length,128);assert.equal(e.timers.size,0);
});

test('actual loadRecipes bounds a hung read transaction and closes its owned connection',async()=>{
  const e=fixture({hungRead:true,seed:[recipe(1)]}),pending=e.api.load();await flush();assert.equal(e.api.state().ahead.length,1);assert.equal(e.dbs[0].closed,0);
  await e.advance(1500);await pending;assert.equal(e.dbs[0].closed,1);assert.equal(e.timers.size,0);
});

test('deduplication uses exact recipeKey across ready local, seed and already demanded entries',async()=>{
  const e=fixture({local:[recipe(1),recipe(2)],seed:[recipe(2),recipe(3),recipe(4)]});e.api.known(recipe(4));
  const result=await e.api.load(),keys=e.api.state().ahead.map(item=>item[1]);
  assert.equal(result.queued,3);assert.equal(new Set(keys).size,3);assert.equal(result.duplicates,2);assert.equal(e.dbs[0].closed,1);
});

test('normal and low queues admit at most 384 and 128 total distinct recipes, including local records',async()=>{
  for(const [low,limit]of [[true,128],[false,384]]){
    const e=fixture({low,local:Array.from({length:6000},(_,i)=>recipe(i+1)),seed:Array.from({length:720},(_,i)=>recipe(i+10000))});
    const result=await e.api.load();assert.equal(result.limit,limit);assert.equal(result.queued,limit);assert.equal(e.api.state().ahead.length,limit);
    await e.api.load();assert.equal(e.fetches.length,1);assert.equal(e.requests.length,1);
    assert.equal(e.fetches[0].url,'/b/pinned/shaders/'+(low?'pipelines_low.json':'pipelines.json'));
  }
});

test('malformed records or a malformed/empty seed are ignored without corrupting the queue',async()=>{
  const invalid=[null,{}, {...recipe(1),st:null}, {...recipe(1),el:[[0,0]]}, {...recipe(1),vs:1234567890123456}];
  const e=fixture({seed:[...invalid,recipe(2),recipe(3)]}),r=await e.api.load();assert.equal(r.queued,2);assert.equal(r.invalid,invalid.length);
  for(const options of [{seed:{}},{seed:[]},{status:404},{badJson:true}]){const f=fixture(options);const result=await f.api.load();assert.equal(result.queued,0);assert.equal(f.dbs[0].closed,1)}
});

test('low prewarming runs one async compile at a time and yields to on-demand compilation',async()=>{
  const e=fixture({seed:[recipe(1),recipe(2),recipe(3)]});await e.api.load();e.api.stubAhead();e.api.step();
  assert.equal(e.compiles.length,1);e.api.step();assert.equal(e.compiles.length,1);
  e.api.finish();e.api.demand(1);e.api.step();assert.equal(e.compiles.length,1);
  e.api.demand(0);e.api.step();assert.equal(e.compiles.length,2);assert.equal(e.api.state().inflight,1);
});

test('a bad unused prewarm descriptor does not abort the worker queue or poison an authoritative demand entry',async()=>{
  const e=fixture({seed:[recipe(1),recipe(2)]});await e.api.load();e.api.stubAhead(true);assert.doesNotThrow(()=>e.api.step());assert.equal(e.compiles.length,1);assert.match(e.logs.at(-1),/Unused pipeline recipe rejected/);
  const f=fixture();f.api.keepDemand();assert.equal(f.api.failedCompile(recipe(50)),false);assert.equal(f.api.hasDemand(),true);
});

test('actual saveRecipes closes its database, bounds retained metadata and coalesces an unfinished save',async()=>{
  const e=fixture({local:Array.from({length:6000},(_,i)=>recipe(i+1))});e.api.record(recipe(10001));e.api.record(recipe(10002));await e.api.save();
  assert.equal(e.puts.length,1);assert.equal(e.puts[0].list.length,6000);assert.equal(e.api.state().saved,6000);assert.equal(e.dbs[0].closed,1);
  const f=fixture({hungRead:true});f.api.record(recipe(1));const first=f.api.save();await flush();await f.api.save();assert.equal(f.requests.length,1);
  await f.advance(1500);await first;assert.equal(f.dbs[0].closed,1);assert.equal(f.api.state().saving,false);assert.equal(f.timers.size,0);
});

test('all records in the installed exact low seed pass shape validation; selection is still capped',()=>{
  const seed=JSON.parse(fs.readFileSync('standalone/b/d045dd0637/shaders/pipelines_low.json','utf8'));
  assert.equal(seed.length,425);assert.equal(seed.filter(helper.validRecipe).length,425);
});

test('adapter preserves actual on-demand pipeline creation and waiting functions (normalizing file newlines)',()=>{
  const original=fs.readFileSync('standalone/b/d045dd0637/wgpu_worker.js','utf8').replace(/\r\n/g,'\n'),adapted=source.replace(/\r\n/g,'\n');
  for(const [start,end]of [['function getPipeline(','// ONE-SHOT'],['function compileAsync(','// Browser: pipelines compile']]){
    const a=original.indexOf(start),b=original.indexOf(end,a);assert(a>=0&&b>a,'Known source boundary');assert(adapted.includes(original.slice(a,b)));
  }
});
