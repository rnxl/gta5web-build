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
    if(overrides.wholeFiles)return new Response(bytes,{status:200});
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

test('Pages whole-file replies produce exact virtual ranges and reuse bounded cached chunks',async()=>{
  const e=fixture({wholeFiles:true});
  assert.equal(await(await e.read('http://test.local/runtime/game.wasm',{headers:{Range:'bytes=2-9'}})).text(),'cdefghij');
  const before=e.requests.length;
  const cached=await e.read('http://test.local/runtime/game.wasm',{headers:{Range:'bytes=1-6'}});
  assert.equal(cached.status,206);assert.equal(cached.headers.get('Content-Range'),'bytes 1-6/14');
  assert.equal(await cached.text(),'bcdefg');assert.equal(e.requests.length,before);
  assert.equal(e.requests.filter(r=>r.path.includes('/chunks/')&&r.range).length,1);
});

test('whole-file cache evicts old chunks at its byte budget',async()=>{
  const e=fixture({wholeFiles:true,cacheBytes:4});
  for(const range of ['bytes=0-0','bytes=4-4','bytes=0-0'])await(await e.read('http://test.local/runtime/game.wasm',{headers:{Range:range}})).arrayBuffer();
  assert.equal(e.requests.filter(r=>r.path.includes('/chunks/')).length,3);
});

test('whole-file fallback rejects same-size corrupt bytes and truncated or oversized files',async()=>{
  for(const replacement of ['wxyz','abc','abcde']){
    const e=fixture({wholeFiles:true}),key=e.blobs.keys().next().value;e.blobs.set(key,Buffer.from(replacement));
    const response=await e.read('http://test.local/runtime/game.wasm',{headers:{Range:'bytes=0-0'}});
    await assert.rejects(response.arrayBuffer(),/integrity mismatch|Truncated|Oversized/);
  }
});

test('unchunked data files also receive verified virtual range responses on Pages',async()=>{
  const bytes=Buffer.from('a small archive'),sha=createHash('sha256').update(bytes).digest('hex'),calls=[];
  const read=create({origin:'http://test.local',manifest:{schema:1,files:{'/data/small.rpf':{
    size:bytes.length,chunkBytes:20,chunks:[sha],sha256:sha,type:'application/octet-stream',direct:true}}},
    fetcher:async(url,init)=>{calls.push(url);return new Response(bytes)}});
  const response=await read('http://test.local/data/small.rpf',{headers:{Range:'bytes=2-6'}});
  assert.equal(response.status,206);assert.equal(await response.text(),'small');assert.equal(calls[0],'http://test.local/data/small.rpf');
});

test('full-file native WASM compiles when Pages ignores the network Range header',async()=>{
  const bytes=Buffer.from([0,97,115,109,1,0,0,0]),sha=createHash('sha256').update(bytes).digest('hex');
  const read=create({origin:'http://test.local',manifest:{schema:1,files:{'/engine.wasm':{
    size:8,chunkBytes:8,chunks:[sha],sha256:sha,type:'application/wasm'}}},fetcher:async()=>new Response(bytes)});
  assert.ok(await WebAssembly.compileStreaming(read('http://test.local/engine.wasm')) instanceof WebAssembly.Module);
});

test('concurrent whole-chunk readers share transfer while one caller cancels independently',async()=>{
  const e=fixture({wholeFiles:true});let release,secondCalls=0;
  const gate=new Promise(resolve=>release=resolve),secondPath=[...e.blobs.keys()][1];
  const read=create({origin:'http://test.local',manifest:e.manifest,fetcher:async(url,init)=>{
    if(new URL(url).pathname===secondPath){secondCalls++;await gate;assert.equal(init.signal.aborted,false)}
    return e.fetcher(url,init);
  }});
  await(await read('http://test.local/runtime/game.wasm',{headers:{Range:'bytes=0-0'}})).text();
  const control=new AbortController();
  const a=await read('http://test.local/runtime/game.wasm',{signal:control.signal,headers:{Range:'bytes=4-4'}});
  const b=await read('http://test.local/runtime/game.wasm',{headers:{Range:'bytes=5-6'}});
  const rejected=assert.rejects(a.text()),other=b.text();
  await new Promise(resolve=>setImmediate(resolve));control.abort();release();
  await rejected;assert.equal(await other,'fg');assert.equal(secondCalls,1);
});

test('parallel whole-file reads keep at most two network transfers active',async()=>{
  const e=fixture({wholeFiles:true});let active=0,peak=0;
  const read=create({origin:'http://test.local',manifest:e.manifest,fetcher:async(url,init)=>{
    active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,5));
    try{return await e.fetcher(url,init)}finally{active--}
  }});
  assert.deepEqual(await Promise.all([0,4,8,12].map(async at=>
    (await read('http://test.local/runtime/game.wasm',{headers:{Range:`bytes=${at}-${at}`}})).text())),['a','e','i','m']);
  assert.equal(peak,2);
});

test('small archive-header reads use the verified prefix instead of a large chunk',async()=>{
  const e=fixture({wholeFiles:true}),file=e.manifest.files['/runtime/game.wasm'];
  file.head={bytes:4,sha256:file.chunks[0]};
  e.blobs.set('/_game/heads/'+file.head.sha256+'.bin',e.data.subarray(0,4));
  const response=await e.read('http://test.local/runtime/game.wasm',{headers:{Range:'bytes=1-2'}});
  assert.equal(response.headers.get('Content-Range'),'bytes 1-2/14');assert.equal(await response.text(),'bc');
  assert.equal(e.requests.filter(r=>r.path.includes('/chunks/')).length,0);
  assert.equal(e.requests.filter(r=>r.path.includes('/heads/')).length,1);
  assert.equal(await(await e.read('http://test.local/runtime/game.wasm',{headers:{Range:'bytes=2-5'}})).text(),'cdef');
});

test('invalid or corrupt archive prefixes fail before game bytes are returned',async()=>{
  const e=fixture({wholeFiles:true}),file=e.manifest.files['/runtime/game.wasm'];
  file.head={bytes:4,sha256:file.chunks[0]};
  e.blobs.set('/_game/heads/'+file.head.sha256+'.bin',Buffer.from('xxxx'));
  await assert.rejects((await e.read('http://test.local/runtime/game.wasm',{headers:{Range:'bytes=0-1'}})).arrayBuffer(),/integrity mismatch/);
  file.head.bytes=999;assert.throws(()=>validate(e.manifest),/Invalid Pages file entry/);
});
