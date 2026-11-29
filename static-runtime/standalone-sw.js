/* Browser-side I/O adapter. The static host only serves files; it has no game API. */
'use strict';
if(typeof importScripts==='function')importScripts('/io-resilience.js');
const MAX_BATCH = 64 * 1024 * 1024;
let manifestPromise;
const stats={requests:0,batches:0,blockedForeignRequests:0,rangeRetries:0,rangeErrors:0};
function isolated(response) {
  // Navigation redirects are opaque responses with status 0. Returning the
  // original lets the browser follow them; reconstructing them is invalid.
  if (response.status === 0) return response;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  if (response.url.endsWith('.wasm')) headers.set('Content-Type', 'application/wasm');
  if (response.url.endsWith('.css')) headers.set('Content-Type', 'text/css');
  return new Response(response.body, {status:response.status,statusText:response.statusText,headers});
}
async function fileManifest(){
  if(!manifestPromise) manifestPromise=fetch('/data/manifest.json').then(async r=>{
    if(!r.ok) throw new Error('Local data manifest is missing');
    const m=await r.json();
    return {sizes:new Map(m.files.map(f=>[f[0],f[1]])),parts:m.parts||{}};
  }).catch(e=>{manifestPromise=null;throw e});
  return manifestPromise;
}
function validName(name){
  return typeof name==='string' && name.length>0 && !name.includes('\\') && !name.includes(':') && !name.startsWith('/') && !name.split('/').some(p=>p==='..'||p==='');
}
async function readRange(name,start,end,m){
  const size=m.sizes.get(name), part=m.parts[name]||0;
  if(!validName(name) || size===undefined || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end<start) throw new Error('Invalid file/range');
  end=Math.min(end,size-1);
  if(start>end) return new Uint8Array();
  const output=new Uint8Array(end-start+1);
  for(let at=start;at<=end;){
    const k=part ? Math.floor(at/part) : -1, shift=k<0?0:k*part;
    const last=part?Math.min(end,shift+part-1):end;
    const path='/data/'+name.split('/').map(encodeURIComponent).join('/')+(k<0?'':'.part'+k);
    let bytes;
    try{bytes=await StandaloneIO.exactRange(path,at-shift,last-shift,{expectedSize:part?Math.min(part,size-shift):size,fetcher:fetch,onRetry:()=>stats.rangeRetries++})}
    catch(error){stats.rangeErrors++;throw new Error('Local file unavailable: '+path+' ('+error.message+')')}
    output.set(bytes,at-start); at=last+1;
  }
  return output;
}
async function batch(request,url){
  try{
    const text=await request.text();
    if(text.length>1024*1024) return new Response('Batch request too large',{status:413});
    const runs=JSON.parse(text), m=await fileManifest();
    if(!Array.isArray(runs)||runs.length>1000) throw new Error('Invalid batch');
    let total=0;
    for(const run of runs){
      if(!Array.isArray(run)||run.length!==3) throw new Error('Invalid run');
      const [name,a,b]=run, size=m.sizes.get(name);
      if(!validName(name)||size===undefined||!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<0||b<a) throw new Error('Invalid file/range');
      total+=Math.max(0,Math.min(size,b+1)-a);
    }
    if(total>MAX_BATCH) return new Response('Batch exceeds 64 MiB',{status:413});
    const chunks=new Array(runs.length);let next=0;
    // Bounded parallel reads retain request order without serializing disk I/O.
    await Promise.all(Array.from({length:Math.min(6,runs.length)},async()=>{
      for(;;){const i=next++;if(i>=runs.length)return;const [name,a,b]=runs[i];chunks[i]=await readRange(name,a,b,m)}
    }));
    const body=new Uint8Array(total); let offset=0;
    for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.length}
    const headers={'Content-Type':'application/octet-stream','X-Run-Lengths':chunks.map(c=>c.length).join(',')};
    if(url.searchParams.get('gz')==='1'){
      // Unlike an HTTP network response, a constructed response is not decoded
      // by Fetch. Deliver uncompressed bytes: the I/O worker expects decoded
      // POST bodies and uses X-Run-Lengths to keep each run's boundary.
      headers['X-Standalone-Compression']='identity';
    }
    return isolated(new Response(body,{headers}));
  }catch(e){return isolated(new Response(String(e.message),{status:400}));}
}
self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url);
  stats.requests++;
  if(url.origin!==self.location.origin){stats.blockedForeignRequests++;e.respondWith(Promise.resolve(Response.error()));return;}
  if(url.pathname==='/standalone-status.json'){e.respondWith(Promise.resolve(isolated(Response.json({...stats,foreignNetworkAllowed:false,mode:'local-static-wasm'}))));return;}
  if(url.pathname==='/data/batch' && e.request.method==='POST'){stats.batches++;e.respondWith(batch(e.request,url));return;}
  if(url.pathname.startsWith('/data/batchc/')){e.respondWith(Promise.resolve(isolated(new Response('',{status:404}))));return;}
  if(url.pathname==='/log' && e.request.method==='POST'){e.respondWith(Promise.resolve(isolated(new Response(null,{status:204}))));return;}
  e.respondWith(fetch(e.request).then(isolated));
});
if(typeof module!=='undefined') module.exports={batch,readRange,validName,isolated};
