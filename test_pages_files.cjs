const {test}=require('node:test'),assert=require('node:assert/strict');
const {create,rangeFor,validate}=require('./deployment/pages-files.js');
const {createHash}=require('node:crypto');
function fixture(overrides={}){
  const data=Buffer.from('abcdefghijklmn'),chunkBytes=4,blobs=new Map(),chunks=[];
  for(let at=0;at<data.length;at+=chunkBytes){const bytes=data.subarray(at,at+chunkBytes),hash=createHash('sha256').update(bytes).digest('hex');chunks.push(hash);blobs.set('/_game/chunks/'+hash+'.bin',bytes)}
  const manifest={schema:1,files:{'/runtime/game.wasm':{size:data.length,chunkBytes,chunks,type:'application/wasm',sha256:createHash('sha256').update(data).digest('hex')}}},requests=[];
  const fetcher=async(input,init)=>{
    const url=new URL(typeof input==='string'?input:input.url,'http://test.local'),headers=new Headers(init?.headers||input.headers);
    requests.push({path:url.pathname,range:headers.get('Range')});
    if(url.pathname==='/pages-files.json')return Response.json(manifest);
    if(!blobs.has(url.pathname))return new Response('ordinary-file');
    const bytes=blobs.get(url.pathname),range=rangeFor(headers.get('Range'),bytes.length);
    return new Response(bytes.subarray(range.start,range.end+1),{status:206,headers:{'Content-Range':`bytes ${range.start}-${range.end}/${bytes.length}`,...overrides.headers}});
  };
  return {data,manifest,requests,blobs,fetcher,read:create({origin:'http://test.local',fetcher,...overrides})};
}
test('Pages file ranges retain suffix/open/clamped semantics and reject invalid ranges',()=>{
  assert.deepEqual(rangeFor('bytes=-3',14),{start:11,end:13,status:206});
  assert.deepEqual(rangeFor('bytes=10-',14),{start:10,end:13,status:206});
  assert.deepEqual(rangeFor('bytes=2-99',14),{start:2,end:13,status:206});
  for(const value of ['bytes=-0','bytes=14-','bytes=4-3','bytes=0-1,3-4','bytes=9007199254740992-','wat'])assert.equal(rangeFor(value,14),null);
});
test('cross-chunk reads fetch only required bytes and retain total virtual size',async()=>{
  const e=fixture(),r=await e.read('http://test.local/runtime/game.wasm',{headers:{Range:'bytes=2-9'}});
  assert.equal(r.status,206);assert.equal(r.headers.get('Content-Range'),'bytes 2-9/14');assert.equal(r.headers.get('Content-Type'),'application/wasm');
  assert.equal(await r.text(),'cdefghij');assert.deepEqual(e.requests.filter(r=>r.range).map(r=>r.range),['bytes=2-3','bytes=0-3','bytes=0-1']);
});
test('full WASM reads stream on demand instead of allocating the complete archive',async()=>{
  const e=fixture(),response=await e.read('http://test.local/runtime/game.wasm');
  assert.equal(response.status,200);assert.equal(response.headers.get('Content-Length'),'14');assert.equal(e.requests.length,1);
  const reader=response.body.getReader();assert.equal(Buffer.from((await reader.read()).value).toString(),'abcd');assert.equal(e.requests.length,2);
  await reader.cancel();assert.equal(e.requests.length,2);
});
test('full-file streaming reconstructs exact original bytes and reuses manifest metadata',async()=>{
  const e=fixture();assert.deepEqual(Buffer.from(await(await e.read('http://test.local/runtime/game.wasm')).arrayBuffer()),e.data);
  assert.equal(await(await e.read('http://test.local/readme.txt')).text(),'ordinary-file');
  assert.equal(e.requests.filter(r=>r.path==='/pages-files.json').length,1);
});
test('navigation Requests retain their browser-created mode and identity',async()=>{
  const request=new Request('http://test.local/play.html');
  Object.defineProperty(request,'mode',{value:'navigate'});
  let received;
  const read=create({origin:'http://test.local',manifest:{schema:1,files:{}},fetcher:async input=>{received=input;return new Response('page')}});
  assert.equal(await(await read(request)).text(),'page');assert.equal(received,request);
});
test('HEAD, suffix and unsatisfiable ranges never fetch unrelated chunks',async()=>{
  const e=fixture(),head=await e.read('http://test.local/runtime/game.wasm',{method:'HEAD'});
  assert.equal(head.headers.get('Content-Length'),'14');assert.equal(await head.text(),'');assert.equal(e.requests.length,1);
  const suffix=await e.read('http://test.local/runtime/game.wasm',{headers:{Range:'bytes=-2'}});assert.equal(await suffix.text(),'mn');
  const bad=await e.read('http://test.local/runtime/game.wasm',{headers:{Range:'bytes=14-15'}});assert.equal(bad.status,416);assert.equal(bad.headers.get('Content-Range'),'bytes */14');assert.equal(e.requests.length,2);
});
test('missing or malformed ranges fail instead of returning incomplete game content',async()=>{
  const e=fixture({headers:{'Content-Range':'bytes 0-3/999'}}),r=await e.read('http://test.local/runtime/game.wasm');
  await assert.rejects(r.arrayBuffer(),/range is unavailable/);
});
test('foreign origins and untrusted chunk paths cannot turn this transport into a proxy',async()=>{
  const e=fixture();await assert.rejects(e.read('https://elsewhere.invalid/runtime/game.wasm'),/Foreign/);assert.equal(e.requests.length,0);
  const bad=structuredClone(e.manifest);bad.files['/runtime/game.wasm'].chunks[0]='https://elsewhere.invalid/a';assert.throws(()=>validate(bad),/Invalid Pages file entry/);
});
test('chunked native module compiles through the real WebAssembly streaming API',async()=>{
  const bytes=Buffer.from([0,97,115,109,1,0,0,0]),hash=createHash('sha256').update(bytes).digest('hex');
  const read=create({origin:'http://test.local',manifest:{schema:1,files:{'/engine.wasm':{size:8,chunkBytes:8,chunks:[hash],type:'application/wasm',sha256:hash}}},fetcher:async()=>new Response(bytes,{status:206,headers:{'Content-Range':'bytes 0-7/8'}})});
  assert.ok(await WebAssembly.compileStreaming(read('http://test.local/engine.wasm')) instanceof WebAssembly.Module);
});
