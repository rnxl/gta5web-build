'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const Capture=require('./static-runtime/gpu-frame-capture.js');
const {install}=require('./static-runtime/frame-capture-page.js');
const pixels=(r,g=r,b=r)=>Uint8Array.from({length:Capture.BYTES},(_,i)=>[r,g,b,255][i%4]);
const tick=()=>new Promise(setImmediate);
function recording(options={}){
  let time=1000,allocations=0,destroyed=0;const events=[],jobs=[];
  const api=Capture.createRecorder({getDevice:()=>({}),now:()=>time,wallNow:()=>0,notify:e=>events.push(e),setTimer:()=>1,clearTimer(){},makeProbe:()=>{
    allocations++;let inFlight=0;return {capture(){if(inFlight>=3)return null;inFlight++;return new Promise((resolve,reject)=>jobs.push({resolve:v=>{inFlight--;resolve(v)},reject:e=>{inFlight--;reject(e)}}))},destroy(){destroyed++}};
  },...options});
  return {api,events,jobs,advance:n=>time+=n,frame:sequence=>api.committed({texture:{},width:1600,height:900,sequence,time}),allocations:()=>allocations,destroyed:()=>destroyed};
}
test('measurements distinguish RGB order, exact black and brightness without classifying alpha as brightness',()=>{
  const black=Capture.statistics(pixels(0));assert.equal(black.brightness,0);assert.equal(black.maxChannel,0);assert.equal(black.nearBlackFraction,1);assert.equal(black.isNearBlack,true);
  const red=Capture.statistics(pixels(255,0,0));assert.ok(Math.abs(red.brightness-54.213)<0.00001);assert.equal(red.maxChannel,255);assert.equal(red.isNearBlack,false);
  assert.throws(()=>Capture.statistics(new Uint8Array(4)),/32 by 18/);
});
test('near-black transitions retain surrounding sequences and explicitly incomplete coverage',()=>{
  const row=(sequence,isNearBlack,status='sampled')=>({sequence,timeMs:sequence*20,status,isNearBlack});
  const [run]=Capture.analyzeRuns([row(1,false),row(2,true),row(3,false,'dropped'),row(4,true),row(5,false)]);
  assert.equal(run.precededByNonBlack,true);assert.equal(run.followedByNonBlack,true);assert.equal(run.blackSamples,2);assert.equal(run.missingSamples,1);assert.equal(run.coverageComplete,false);assert.equal(run.durationMs,60);
  const [initial]=Capture.analyzeRuns([row(1,true),row(2,false)]);assert.equal(initial.precededByNonBlack,false);
  const [unfinished]=Capture.analyzeRuns([row(1,false),row(2,true)]);assert.equal(unfinished.followedByNonBlack,false);
});
test('inactive capture performs no device allocation; bounded readbacks count all dropped coverage',async()=>{
  const e=recording();e.frame(1);assert.equal(e.allocations(),0);e.api.start();for(let i=1;i<=5;i++)e.frame(i);
  assert.equal(e.api.status().published,5);assert.equal(e.api.status().dropped,2);assert.equal(e.api.status().pending,3);
  e.jobs.forEach(j=>j.resolve(pixels(90)));const report=await e.api.stop();assert.equal(report.summary.sampled,3);assert.equal(report.summary.pending,0);assert.equal(report.records.length,5);assert.equal(e.destroyed(),1);
  assert.equal(report.summary.sampled+report.summary.failed+report.summary.dropped,report.summary.published);
});
test('out-of-order GPU completions analyze publication order and never fabricate complete coverage',async()=>{
  const e=recording();e.api.start();e.frame(10);e.frame(11);e.frame(12);e.jobs[1].resolve(pixels(0));await tick();assert.equal(e.api.status().blackTransitions,0);
  e.jobs[0].resolve(pixels(150));await tick();e.jobs[2].resolve(pixels(0));await tick();e.advance(60);e.frame(13);e.jobs[3].resolve(pixels(150));await tick();
  const report=await e.api.stop();assert.deepEqual(report.records.map(r=>r.sequence),[10,11,12,13]);assert.equal(report.summary.blackTransitions,1);assert.equal(report.summary.fullySampledBlackTransitions,1);assert.equal(report.blackRuns[0].precedingSequence,10);assert.equal(report.blackRuns[0].followingSequence,13);
});
test('readback errors, lost sequences and a black interval remain explicit in report coverage',async()=>{
  const e=recording();e.api.start();e.frame(1);e.jobs[0].resolve(pixels(150));await tick();e.frame(2);e.jobs[1].resolve(pixels(0));await tick();e.frame(3);e.jobs[2].reject(Error('Device was lost'));await tick();e.frame(5);e.jobs[3].resolve(pixels(100));
  const report=await e.api.stop();assert.equal(report.summary.failed,1);assert.equal(report.summary.sequenceGaps,1);assert.equal(report.summary.blackTransitions,1);assert.equal(report.summary.fullySampledBlackTransitions,0);assert.equal(report.blackRuns[0].missingSamples,2);assert.match(report.summary.lastError,/lost/);
});
test('frame count and thumbnail retention are bounded; a fresh recording replaces the prior bounded report',async()=>{
  const e=recording({maxRecords:3,maxThumbnails:2});e.api.start();for(let i=1;i<=3;i++){e.advance(1100);e.frame(i);e.jobs.at(-1).resolve(pixels(i*30));await tick()}
  e.frame(4);await tick();const report=e.api.report();assert.equal(report.summary.active,false);assert.equal(report.summary.stopReason,'frame-limit');assert.equal(report.records.length,3);assert.equal(report.records.filter(r=>r.rgbaBase64).length,2);
  assert.equal(Buffer.from(report.records[0].rgbaBase64,'base64').length,Capture.BYTES);e.api.start();assert.equal(e.api.report().records.length,0);await e.api.stop();
});
test('time limit stops capture and telemetry failures never escape the committed callback',async()=>{
  const e=recording({maxDurationMs:50,notify:()=>{throw Error('Closed channel')}});e.api.start();e.advance(51);assert.equal(e.frame(1),false);await tick();assert.equal(e.api.report().summary.stopReason,'time-limit');
});
function mockGPU(){
  const buffers=[],scopes=[],mappers=[];let error=null;
  const device={pushErrorScope:s=>scopes.push('push '+s),popErrorScope:()=>{scopes.push('pop');const value=error;error=null;return Promise.resolve(value)},
    createBindGroupLayout:()=>({}),createPipelineLayout:()=>({}),createShaderModule:()=>({}),createComputePipeline:()=>({}),createBindGroup:()=>({}),
    createBuffer:d=>{const buffer={bytes:new Uint8Array(d.size),destroyed:false,destroy(){this.destroyed=true},unmap(){},mapAsync:()=>new Promise((resolve,reject)=>mappers.push({resolve,reject})),getMappedRange(){return this.bytes.buffer}};buffers.push(buffer);return buffer},
    createCommandEncoder:()=>({beginComputePass:()=>({setPipeline(){},setBindGroup(){},dispatchWorkgroups(){},end(){}}),copyBufferToBuffer(){},finish:()=>({})}),queue:{submit(){}}
  };
  return {device,buffers,scopes,mappers,error:value=>error=value,probe:options=>Capture.createProbe({device,bufferUsage:{STORAGE:1,COPY_SRC:2,COPY_DST:4,MAP_READ:8},mapMode:{READ:1},...options})};
}
test('GPU probe has at most three in-flight readbacks and closes scopes synchronously before returning',async()=>{
  const e=mockGPU(),probe=e.probe(),sample={texture:{createView:()=>({})}};
  const pending=[probe.capture(sample),probe.capture(sample),probe.capture(sample)];assert.equal(probe.capture(sample),null);assert.equal(probe.snapshot().inFlight,3);assert.equal(e.buffers.length,6);
  assert.deepEqual(e.scopes.slice(0,4),['push out-of-memory','push validation','pop','pop']);e.mappers.forEach(m=>m.resolve());await Promise.all(pending);assert.equal(probe.snapshot().inFlight,0);assert.ok(probe.snapshot().bytes<=13824);probe.destroy();assert.ok(e.buffers.every(b=>b.destroyed));
});
test('failed and stalled readbacks destroy their diagnostic buffers without escaping to the game',async()=>{
  const e=mockGPU(),probe=e.probe({timeoutMs:10}),sample={texture:{createView:()=>({})}};
  const failed=probe.capture(sample);e.mappers[0].reject(Error('Mapping failed'));await assert.rejects(failed,/Mapping failed/);assert.equal(probe.snapshot().slots,0);
  await assert.rejects(probe.capture(sample),/timed out/);assert.equal(probe.snapshot().slots,0);assert.ok(e.buffers.every(b=>b.destroyed));probe.destroy();
});
test('diagnostic validation errors are consumed by the probe own scopes',async()=>{
  const e=mockGPU(),probe=e.probe();e.error(Error('Probe validation'));const promise=probe.capture({texture:{createView:()=>({})}});e.mappers[0].resolve();await assert.rejects(promise,/Probe validation/);assert.equal(e.scopes.filter(v=>v==='pop').length,2);probe.destroy();
});
class Element{
  constructor(tag){this.tag=tag;this.children=[];this.listeners={};this.dataset={};this.textContent=''}
  append(...elements){this.children.push(...elements)}setAttribute(k,v){this[k]=v}addEventListener(k,fn){this.listeners[k]=fn}click(){this.listeners.click?.()}
}
function page(diagnostics){
  const doc={head:new Element('head'),body:new Element('body'),readyState:'complete',createElement:tag=>new Element(tag)},channels=[];let blob;
  const win={document:doc,location:{search:diagnostics?'?diagnostics=1':''},StandaloneSession:'session',addEventListener(){},setTimeout:fn=>fn(),Blob,URL:{createObjectURL:value=>{blob=value;return 'blob:local'},revokeObjectURL(){}},BroadcastChannel:class{constructor(name){this.name=name;this.sent=[];channels.push(this)}postMessage(message){this.sent.push(message)}close(){}}};
  const api=install({window:win,document:doc,autoTick:false});return {api,doc,channel:channels[0],channels,blob:()=>blob};
}
test('page recording controls are opt-in and expose recording, coverage and local JSON download',async()=>{
  assert.equal(page(false).api,null);assert.equal(page(false).channels.length,0);
  const e=page(true),panel=e.doc.body.children[0],button=text=>panel.children.find(child=>child.textContent===text);assert.equal(e.channel.name,'game-capture-session');button('Start frame recording').click();assert.equal(e.channel.sent.at(-1).command,'start');button('Stop frame recording').click();assert.equal(e.channel.sent.at(-1).command,'stop');
  const summary={startedAt:'2026-11-29T00:00:00.000Z',active:false,stopping:false,elapsedMs:1200,published:4,sampled:3,nearBlack:1,blackTransitions:1,fullySampledBlackTransitions:0,dropped:1,failed:0,pending:0,sequenceGaps:0};
  e.channel.onmessage({data:{source:'gpu-capture',kind:'capture-status',status:summary}});assert.equal(panel.dataset.sampled,'3');assert.equal(panel.dataset.dropped,'1');assert.match(panel.children.at(-1).textContent,/Black transitions 1/);
  button('Download frame recording').click();assert.equal(e.channel.sent.at(-1).command,'report');e.channel.onmessage({data:{source:'gpu-capture',kind:'capture-report',report:{schema:1,summary,records:[{sequence:2,status:'dropped'}]}}});
  const downloaded=JSON.parse(await e.blob().text());assert.equal(downloaded.records[0].status,'dropped');assert.equal(downloaded.summary.sampled,3);
});
