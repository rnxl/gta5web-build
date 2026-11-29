// Invoked by the Python adapter test against the actual adapted worker source.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync(process.argv[2],'utf8'),messages=[];
let fetcher;
const context={console,Map,Set,Uint8Array,Int32Array,DataView,URLSearchParams,performance,TextEncoder,
  StandaloneIO:require('./static-runtime/io-resilience.js'),StandaloneMemory:require('./static-runtime/game-memory.js'),
  navigator:{deviceMemory:8},setInterval:()=>0,setTimeout,clearTimeout,fetch:(...args)=>fetcher(...args),importScripts:()=>{},
  BroadcastChannel:class{constructor(name){this.name=name}postMessage(data){messages.push({name:this.name,data})}},
  self:{location:{search:'?iomb=128&session=fixture'},navigator:{deviceMemory:8},addEventListener:()=>{},postMessage:()=>{}}
};
vm.runInNewContext(source+`\n;globalThis.testIO={readWithoutStore,serve,setMemory:m=>{mem=m;HEAPU8=new Uint8Array(m.buffer);HEAP32=new Int32Array(m.buffer)},setFiles:f=>files=f,setTable:t=>table=t};`,context);
(async()=>{
  let actual=new SharedArrayBuffer(65536),cached=actual,grows=0;
  const memory={get buffer(){return cached},grow(delta){assert.equal(delta,0n);grows++;cached=actual}};
  context.testIO.setMemory(memory);context.testIO.setFiles([{path:'asset.bin',size:4,part:0,v:'fixture'}]);
  fetcher=async()=>{actual=new SharedArrayBuffer(131072);return new Response('abcd',{status:206,headers:{'Content-Range':'bytes 0-3/4'}})};
  assert.equal(await context.testIO.readWithoutStore(0,0,4,66000),4);assert.equal(Buffer.from(new Uint8Array(actual,66000,4)).toString(),'abcd');assert.ok(grows>0);
  // A distinct failed block request must wake the native waiter with -1.
  context.testIO.setFiles([{path:'asset.bin',size:4,part:0,v:'fixture'},{path:'missing.bin',size:4,part:0,v:'fixture'}]);
  context.testIO.setTable(0);const words=new Int32Array(actual);words[17]=1;words[18]=0;words[19]=0;words[20]=1024;words[21]=0;words[22]=4;
  fetcher=async()=>new Response('missing',{status:404});await context.testIO.serve(0);assert.equal(words[16],2);assert.equal(words[23],-1);
  assert.ok(messages.some(m=>m.name==='game-health-fixture'&&m.data.kind==='asset-read-failed'&&m.data.fatal));
})().catch(error=>{console.error(error);process.exitCode=1});
