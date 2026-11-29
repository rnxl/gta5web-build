const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/static-runtime/standalone-sw.js','utf8');
function environment({sizes=[['file.bin',8]],parts={},rangeSupport=true,onRange}={}){
  const events={},requests=[];
  const files=new Map([['/data/file.bin',Buffer.from('abcdefgh')],['/data/file.bin.part0',Buffer.from('abcd')],['/data/file.bin.part1',Buffer.from('efgh')]]);
  const self={location:{origin:'http://localhost:8080'},addEventListener:(name,fn)=>events[name]=fn};
  const fetch=async(url,options={})=>{
    const pathname=typeof url==='string'?new URL(url,self.location.origin).pathname:new URL(url.url).pathname;
    requests.push({pathname,options});
    if(pathname==='/data/manifest.json')return Response.json({files:sizes,parts});
    const file=files.get(pathname);
    if(!file)return new Response('',{status:404});
    const match=/bytes=(\d+)-(\d+)/.exec(options.headers?.Range||'');
    if(match&&onRange)await onRange(options.headers.Range);
    return match&&rangeSupport?new Response(file.subarray(+match[1],+match[2]+1),{status:206,headers:{'Content-Range':`bytes ${+match[1]}-${Math.min(+match[2],file.length-1)}/${file.length}`}}):new Response(file);
  };
  const module={exports:{}};
  vm.runInNewContext(source,{self,fetch,Response,Headers,URL,Uint8Array,Map,module,StandaloneIO:require('./static-runtime/io-resilience.js')},{filename:'standalone-sw.js'});
  return {...module.exports,events,requests,files};
}
test('browser batch reads clamp EOF and preserve boundaries',async()=>{
  const e=environment(),request=new Request('http://localhost:8080/data/batch',{method:'POST',body:JSON.stringify([['file.bin',1,3],['file.bin',6,99],['file.bin',99,100]])});
  const response=await e.batch(request,new URL(request.url));
  assert.equal(response.status,200);assert.equal(response.headers.get('X-Run-Lengths'),'3,2,0');assert.equal(await response.text(),'bcdgh');
});
test('split archive ranges join across part boundaries',async()=>{
  const e=environment({parts:{'file.bin':4}});
  assert.equal(Buffer.from(await e.readRange('file.bin',2,6,{sizes:new Map([['file.bin',8]]),parts:{'file.bin':4}})).toString(),'cdefg');
  assert.equal(e.requests.length,2);
});
test('gzip POST requests return decoded bytes as the I/O worker expects',async()=>{
  const e=environment(),request=new Request('http://localhost:8080/data/batch?gz=1',{method:'POST',body:'[["file.bin",0,3]]'});
  const response=await e.batch(request,new URL(request.url));
  assert.equal(await response.text(),'abcd');assert.equal(response.headers.get('Content-Encoding'),null);
});
test('malformed and traversal batches cannot read local files',async()=>{
  for(const runs of [{},[null],[['../file.bin',0,1]],[['file.bin','0',1]],[['file.bin',-1,1]]]){
    const e=environment(),request=new Request('http://localhost:8080/data/batch',{method:'POST',body:JSON.stringify(runs)});
    assert.equal((await e.batch(request,new URL(request.url))).status,400);
    assert.equal(e.requests.filter(r=>r.pathname!=='/data/manifest.json').length,0);
  }
});
test('oversized batches are rejected before allocating data',async()=>{
  const e=environment({sizes:[['file.bin',100000000]]}),request=new Request('http://localhost:8080/data/batch',{method:'POST',body:'[["file.bin",0,67108864]]'});
  assert.equal((await e.batch(request,new URL(request.url))).status,413);
});
test('a static host without range support produces a clear error',async()=>{
  const e=environment({rangeSupport:false});
  await assert.rejects(e.readRange('file.bin',0,1,{sizes:new Map([['file.bin',8]]),parts:{}}),/must support HTTP byte ranges/);
});
test('service worker supplies isolation headers',()=>{
  const e=environment(),response=e.isolated(new Response('hello'));
  assert.equal(response.headers.get('Cross-Origin-Opener-Policy'),'same-origin');
  assert.equal(response.headers.get('Cross-Origin-Embedder-Policy'),'require-corp');
});

test('canonical page redirects and network errors retain their original status-zero response',()=>{
  const e=environment(),redirect=Response.error(),failure=Response.error();
  Object.defineProperty(redirect,'type',{value:'opaqueredirect'});
  assert.equal(e.isolated(redirect),redirect);assert.equal(e.isolated(failure),failure);
});
test('foreign-origin requests are blocked without contacting a remote host',async()=>{
  const e=environment();let result;
  e.events.fetch({request:new Request('https://playgta5.com/data/file.bin'),respondWith:p=>result=p});
  assert.equal((await result).type,'error');assert.equal(e.requests.length,0);
});
test('missing cached batches return 404 and trigger the local POST path',async()=>{
  const e=environment();let result;
  e.events.fetch({request:new Request('http://localhost:8080/data/batchc/test.bin'),respondWith:p=>result=p});
  assert.equal((await result).status,404);assert.equal(e.requests.length,0);
});
test('local diagnostics attest that foreign network forwarding is disabled',async()=>{
  const e=environment();let result;
  e.events.fetch({request:new Request('http://localhost:8080/standalone-status.json'),respondWith:p=>result=p});
  const s=await (await result).json();assert.equal(s.foreignNetworkAllowed,false);assert.equal(s.mode,'local-static-wasm');
});

test('batch reads overlap six range requests and retain ordering as reads finish',async()=>{
  let active=0,peak=0;const gates=[];
  const e=environment({onRange:async()=>{active++;peak=Math.max(peak,active);await new Promise(r=>gates.push(r));active--}});
  const runs=Array.from({length:12},(_,i)=>['file.bin',i%8,i%8]);
  const request=new Request('http://localhost:8080/data/batch',{method:'POST',body:JSON.stringify(runs)}),pending=e.batch(request,new URL(request.url));
  await new Promise(setImmediate);assert.equal(active,6);
  while(gates.length){gates.splice(0).reverse().forEach(r=>r());await new Promise(setImmediate)}
  const response=await pending;assert.equal(await response.text(),'abcdefghabcd');assert.equal(peak,6);
});
