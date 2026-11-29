const {test}=require('node:test'),assert=require('node:assert/strict');
const {frameGate,createPresenter,deadline,fetchRetry}=require('./static-runtime/game-presentation.js');
test('shader fetch preserves the global receiver required by browser worker native fetch',async()=>{
  const value=await fetchRetry(function(){assert.equal(this,globalThis);return Promise.resolve(new Response('shader'));},'/shader',{}, {read:'text'});
  assert.equal(value,'shader');
});
function harness(options={}){
  let time=1,currentEncoder=null,configured=0,textureId=0,recovered=0;
  const submitted=[],textures=[],notifications=[],scopeErrors=[],scopes=[];
  const health={invalid:false,fatal:false,epoch:0,snapshot(){return {frameInvalid:this.invalid,fatal:this.fatal,epoch:this.epoch}},beginFrame(){this.invalid=false},recovered(){recovered++},fault(kind,text,{fatal=false}={}){this.invalid=true;this.fatal||=fatal;this.epoch++;notifications.push({kind,text,fatal})}};
  const surface={color:'initial',createView(){return {texture:this}}};
  let width=64,height=64;
  const canvas={get width(){return width},set width(v){width=v;surface.color='cleared'},get height(){return height},set height(v){height=v;surface.color='cleared'}};
  const context={configure(){configured++;surface.color='cleared'},getCurrentTexture(){if(options.acquireFailure){options.acquireFailure=false;throw Error('acquire failed')}return surface}};
  const device={queue:{onSubmittedWorkDone:async()=>{}},pushErrorScope:filter=>scopes.push(filter),popErrorScope:()=>{assert.ok(scopes.pop());return Promise.resolve(scopeErrors.shift()||null)},
    createBindGroupLayout:()=>({}),createShaderModule:()=>({}),createPipelineLayout:()=>({}),createRenderPipeline:()=>({}),
    createBindGroup:d=>({source:d.entries[0].resource.texture}),
    createTexture:d=>{const texture={id:++textureId,width:d.size.width,height:d.size.height,color:'zero',destroyed:false,createView(){return {texture:this}},destroy(){this.destroyed=true}};textures.push(texture);return texture}
  };
  function encoder(){return currentEncoder||(currentEncoder={ops:[],beginRenderPass(desc){const target=desc.colorAttachments[0].view.texture;let bg;return {setPipeline(){},setBindGroup(_,v){bg=v},draw(){currentEncoder.ops.push(()=>{target.color=bg.source.color})},end(){}}}})}
  function flush(reason){submitted.push(reason);for(const operation of currentEncoder?.ops||[])operation();currentEncoder=null}
  const presenter=createPresenter({device,canvas,context,format:'bgra8unorm',encoder,flush,health,notify:v=>notifications.push(v),now:()=>time,textureUsage:{RENDER_ATTACHMENT:16,TEXTURE_BINDING:4},...options});
  const source=color=>({color,createView(){return {texture:this}}});
  const sample=(color='red',extra={})=>({source:source(color),width:64,height:64,skipped:0,pendingSkipped:0,errors:0,...extra});
  presenter.beginFrame();return {presenter,health,canvas,context,surface,textures,notifications,scopeErrors,scopes,submitted,sample,advance:n=>time+=n,get configured(){return configured},get recovered(){return recovered}};
}
test('frame completeness never expires into accepting a partial or invalid image',()=>{
  let time=0;const g=frameGate({strictSkippedDraws:true,now:()=>time});
  assert.equal(g.assess({sourceValid:true,skipped:0}),true);g.committed();
  for(let n=1;n<=20;n++){time+=500;assert.equal(g.assess({sourceValid:true,skipped:n,pendingSkipped:n}),false)}
  assert.equal(g.snapshot().stalled,true);assert.equal(g.snapshot().held,20);
  assert.equal(g.assess({sourceValid:true,skipped:21,pendingSkipped:20}),false);
  assert.equal(g.assess({sourceValid:true,skipped:21,pendingSkipped:20}),true);
});
test('unknown skipped draws are reported separately until runtime evidence supports strict gating',()=>{
  const g=frameGate();assert.equal(g.assess({sourceValid:true,skipped:5,pendingSkipped:0}),true);assert.equal(g.snapshot().unclassifiedSkippedDraws,5);
});
test('candidate validation failure cannot replace a complete frame or reconfigure the canvas',async()=>{
  const h=harness();await h.presenter.present(h.sample('green'));assert.equal(h.surface.color,'green');
  h.scopeErrors.push(Error('bad command buffer'),null);await h.presenter.present(h.sample('red'));
  assert.equal(h.surface.color,'green');assert.equal(h.configured,1);assert.equal(h.presenter.snapshot().published,1);assert.equal(h.presenter.snapshot().held,1);
  assert.equal(h.recovered,1);assert.ok(h.notifications.some(n=>n.kind==='validation'));
  await h.presenter.present(h.sample('blue'));assert.equal(h.surface.color,'blue');assert.equal(h.recovered,2);
});
test('a failed canvas publication replays the previous validated history without reporting recovery',async()=>{
  const h=harness();await h.presenter.present(h.sample('green'));
  h.scopeErrors.push(null,null,null,null,Error('canvas draw invalid'),null);await h.presenter.present(h.sample('red'));
  assert.equal(h.surface.color,'green');assert.ok(h.submitted.includes('restore-history'));assert.equal(h.presenter.snapshot().published,1);assert.equal(h.recovered,1);
});
test('a health fault arriving during final publication cannot promote or report a candidate recovered',async()=>{
  const h=harness();await h.presenter.present(h.sample('green'));
  const original=h.presenter.snapshot().published;
  // A pop-scope thenable represents a fault delivered at the asynchronous
  // boundary between submitting the canvas pass and promoting its history.
  h.scopeErrors.push(null,null,null,null,{then(resolve){h.health.fault('late-validation','late asynchronous fault');resolve(null)}},null);
  await h.presenter.present(h.sample('red'));assert.equal(h.presenter.snapshot().published,original);assert.equal(h.recovered,1);assert.equal(h.surface.color,'green');
});
test('missing target, long holds and diagnostic injections preserve the last complete image',async()=>{
  const h=harness();await h.presenter.present(h.sample('green'));h.advance(10000);
  await h.presenter.present(h.sample('red',{source:null}));assert.equal(h.surface.color,'green');
  h.advance(3000);await h.presenter.present(h.sample('red',{source:null}));assert.ok(h.presenter.snapshot().stalled);
  assert.equal(h.presenter.inject('simulate-missing-pipeline'),true);await h.presenter.present(h.sample('red'));assert.equal(h.surface.color,'green');
  await h.presenter.present(h.sample('blue'));assert.equal(h.surface.color,'blue');assert.equal(h.presenter.snapshot().stalled,false);
});
test('intentional black frames and ordinary night scenes are published without a brightness heuristic',async()=>{
  const h=harness();await h.presenter.present(h.sample('black'));assert.equal(h.surface.color,'black');assert.equal(h.presenter.snapshot().published,1);
});
test('history allocation is bounded and oversized candidates do not clear or resize the visible image',async()=>{
  const h=harness({maxHistoryBytes:65536});await h.presenter.present(h.sample('green'));const before=h.textures.length;
  await h.presenter.present(h.sample('red',{width:4096,height:4096}));assert.equal(h.textures.length,before);assert.equal(h.surface.color,'green');assert.equal(h.canvas.width,64);
});
test('external canvas reset while holding a bad frame restores valid history',async()=>{
  const h=harness();await h.presenter.present(h.sample('green'));h.canvas.width=100;assert.equal(h.surface.color,'cleared');
  await h.presenter.present(h.sample('red',{source:null}));assert.equal(h.surface.color,'green');assert.equal(h.canvas.width,64);
});
test('fatal device state prevents further candidate promotion; OOM is fatal and scopes stay balanced',async()=>{
  const h=harness();await h.presenter.present(h.sample('green'));h.scopeErrors.push(null,Error('out of memory'));await h.presenter.present(h.sample('red'));
  assert.equal(h.health.fatal,true);assert.equal(h.presenter.snapshot().published,1);assert.equal(h.scopes.length,0);await h.presenter.present(h.sample('blue'));assert.equal(h.presenter.snapshot().published,1);
});
test('shader requests retry transient failure, reject permanent absence and abort hung fetches',async()=>{
  let calls=0;const response=await fetchRetry(async()=>({ok:++calls===2,status:503}),'/shader',{}, {timeoutMs:20});assert.equal(response.ok,true);assert.equal(calls,2);
  calls=0;await assert.rejects(fetchRetry(async()=>{calls++;return {ok:false,status:404}},'/missing',{}, {timeoutMs:20}),/404/);assert.equal(calls,1);
  await assert.rejects(fetchRetry((_,init)=>new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(Error('aborted')))),'/hung',{}, {attempts:1,timeoutMs:5}),/aborted/);
  await assert.rejects(deadline(new Promise(()=>{}),5,'pipeline'),/timed out/);
});
test('shader response deadlines bound headers even when fetch ignores abort',async()=>{
  await assert.rejects(fetchRetry(()=>new Promise(()=>{}),'/ignored-abort',{}, {attempts:1,timeoutMs:5}),/timed out/);
});
test('shader response body stalls are cancelled and retried before publishing data',async()=>{
  let calls=0,cancelled=0,aborted=0;
  const fetcher=async(_,init)=>{const attempt=++calls;init.signal.addEventListener('abort',()=>aborted++);return {ok:true,status:200,body:{cancel(){cancelled++}},text(){return attempt===1?new Promise(()=>{}):Promise.resolve('complete shader source')}}};
  assert.equal(await fetchRetry(fetcher,'/body',{}, {attempts:2,timeoutMs:5,read:'text'}),'complete shader source');
  assert.equal(calls,2);assert.equal(cancelled,1);assert.equal(aborted,1);
  await assert.rejects(fetchRetry(async()=>({ok:true,status:200,arrayBuffer:()=>new Promise(()=>{}),body:{cancel(){cancelled++}}}),'/pack',{}, {attempts:1,timeoutMs:5,read:'arrayBuffer'}),/timed out/);
  assert.equal(cancelled,2);
});
