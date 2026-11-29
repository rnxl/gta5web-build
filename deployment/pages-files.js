/* Read large static files from bounded Pages chunks. No remote asset origin. */
(function(root,factory){
  'use strict';const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;else root.StandalonePagesFiles=api;
})(typeof globalThis!=='undefined'?globalThis:self,function(){
  'use strict';
  function validate(manifest){
    if(manifest?.schema!==1||!manifest.files||typeof manifest.files!=='object'||Array.isArray(manifest.files))throw Error('Invalid Pages file manifest');
    const entries=Object.entries(manifest.files);
    if(entries.length>20000)throw Error('Pages file manifest exceeds its limit');
    for(const [name,file]of entries){
      if(!name.startsWith('/')||name.includes('\\')||name.includes('?')||name.includes('#')||name.split('/').includes('..')||
        !Number.isSafeInteger(file.size)||file.size<=0||!Number.isSafeInteger(file.chunkBytes)||file.chunkBytes<=0||file.chunkBytes>25*1048576||
        !Array.isArray(file.chunks)||file.chunks.length!==Math.ceil(file.size/file.chunkBytes)||
        !file.chunks.every(hash=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash))||
        typeof file.type!=='string'||/[\r\n]/.test(file.type)||!/^[a-f0-9]{64}$/.test(file.sha256)||
        file.direct!==undefined&&(file.direct!==true||file.size>file.chunkBytes||file.chunks[0]!==file.sha256)||
        file.head!==undefined&&(!Number.isSafeInteger(file.head?.bytes)||file.head.bytes<=0||file.head.bytes>Math.min(1048576,file.size,file.chunkBytes)||
          !/^[a-f0-9]{64}$/.test(file.head.sha256)))throw Error('Invalid Pages file entry: '+name);
    }
    return manifest;
  }
  function rangeFor(value,size){
    if(!value)return {start:0,end:size-1,status:200};
    const match=/^bytes=(\d*)-(\d*)$/.exec(value);
    if(!match||!match[1]&&!match[2])return null;
    let start,end;
    if(!match[1]){const suffix=Number(match[2]);if(!Number.isSafeInteger(suffix)||suffix<=0)return null;start=Math.max(0,size-suffix);end=size-1}
    else{start=Number(match[1]);end=match[2]?Number(match[2]):size-1}
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return null;
    return {start,end:Math.min(end,size-1),status:206};
  }
  function create(options){
    const fetcher=options.fetcher,origin=options.origin;let manifestPromise;
    // Pages returns complete static files even when Range is supplied. Retain
    // at most two 20 MiB chunks, coalesce concurrent reads and limit transfers.
    const cacheLimit=options.cacheBytes??40*1048576,cache=new Map(),pending=new Map(),queue=[];
    let cachedBytes=0,active=0,fullOnly=false;
    function pump(){while(active<2&&queue.length){const job=queue.shift();active++;
      Promise.resolve().then(job.work).then(job.resolve,job.reject).finally(()=>{active--;pump()})}}
    function schedule(work){return new Promise((resolve,reject)=>{queue.push({work,resolve,reject});pump()})}
    function remember(key,bytes){
      if(bytes.byteLength>cacheLimit)return;
      const old=cache.get(key);if(old){cachedBytes-=old.byteLength;cache.delete(key)}
      while(cachedBytes+bytes.byteLength>cacheLimit&&cache.size){const first=cache.keys().next().value;cachedBytes-=cache.get(first).byteLength;cache.delete(first)}
      cache.set(key,bytes);cachedBytes+=bytes.byteLength;
    }
    async function boundedBody(response,size){
      if(!response.body)throw Error('Truncated static chunk');
      const reader=response.body.getReader(),bytes=new Uint8Array(size);let at=0;
      try{for(;;){const item=await reader.read();if(item.done)break;
        if(at+item.value.byteLength>size)throw Error('Oversized static chunk');bytes.set(item.value,at);at+=item.value.byteLength}
        if(at!==size)throw Error('Truncated static chunk');return bytes;
      }catch(error){try{await reader.cancel()}catch{}throw error}
    }
    function shared(key,work,signal){
      if(signal.aborted)return Promise.reject(signal.reason||Error('Asset read aborted'));
      let job=pending.get(key);
      if(!job){const control=new AbortController();job={control,users:0,settled:false};
        job.promise=schedule(()=>{if(control.signal.aborted)throw control.signal.reason;return work(control.signal)});
        pending.set(key,job);job.promise.then(()=>{job.settled=true;pending.delete(key)},()=>{job.settled=true;pending.delete(key)});
      }
      job.users++;
      return new Promise((resolve,reject)=>{
        let done=false;
        function release(){if(done)return false;done=true;signal.removeEventListener('abort',abort);
          if(--job.users===0&&!job.settled)job.control.abort();return true}
        function abort(){if(release())reject(signal.reason||Error('Asset read aborted'))}
        signal.addEventListener('abort',abort,{once:true});
        job.promise.then(value=>{if(release())resolve(value)},error=>{if(release())reject(error)});
      });
    }
    async function chunkRange(source,first,last,size,hash,signal){
      const key=source+'|'+hash,hit=cache.get(key);
      if(hit){cache.delete(key);cache.set(key,hit);return hit.slice(first,last+1)}
      const complete=fullOnly;
      const result=await shared(key+(complete?'|full':'|'+first+'-'+last),async networkSignal=>{
        const response=await fetcher(source,{cache:'force-cache',headers:complete?{}:{Range:`bytes=${first}-${last}`},signal:networkSignal});
        if(response.status===206){
          if(complete||response.headers.get('Content-Range')!==`bytes ${first}-${last}/${size}`)throw Error('Static chunk range is unavailable');
          return {bytes:await boundedBody(response,last-first+1),full:false};
        }
        if(response.status!==200){try{await response.body?.cancel()}catch{}throw Error('Static chunk is unavailable ('+response.status+')')}
        fullOnly=true;
        const bytes=await boundedBody(response,size);
        const digest=new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes));
        if(Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')!==hash)throw Error('Static chunk integrity mismatch');
        remember(key,bytes);return {bytes,full:true};
      },signal);
      return result.full?result.bytes.slice(first,last+1):result.bytes;
    }
    async function metadata(){
      if(!manifestPromise)manifestPromise=Promise.resolve().then(async()=>{
        if(options.manifest)return validate(options.manifest);
        const response=await fetcher(new URL('/pages-files.json',origin).href,{cache:'no-cache'});
        if(!response.ok)throw Error('Pages file manifest is unavailable ('+response.status+')');
        return validate(await response.json());
      }).catch(error=>{manifestPromise=null;throw error});
      return manifestPromise;
    }
    return async function pagesFetch(input,init){
      // Navigation requests have mode=navigate, which is invalid as a fresh
      // RequestInit. Preserve the browser's existing Request object instead.
      const request=input instanceof Request?(init?new Request(input,init):input):new Request(new URL(String(input),origin),init);
      const url=new URL(request.url);
      if(url.origin!==origin)throw Error('Foreign Pages asset origin is not allowed');
      const file=(await metadata()).files[url.pathname];
      if(!file)return fetcher(input,init);
      if(file.direct&&!request.headers.has('Range'))return fetcher(input,init);
      if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
      const range=rangeFor(request.headers.get('Range'),file.size);
      if(!range)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+file.size}});
      const headers=new Headers({'Content-Type':file.type,'Content-Length':String(range.end-range.start+1),'Accept-Ranges':'bytes',
        'ETag':'"'+file.sha256+'"','Cache-Control':'public, max-age=31536000, immutable'});
      if(range.status===206)headers.set('Content-Range',`bytes ${range.start}-${range.end}/${file.size}`);
      if(request.method==='HEAD')return new Response(null,{status:range.status,headers});
      const abort=new AbortController();
      const relayAbort=()=>abort.abort(request.signal.reason);
      request.signal.addEventListener('abort',relayAbort,{once:true});
      if(request.signal.aborted)relayAbort();
      let position=range.start;
      const useHead=file.head&&range.end<file.head.bytes;
      const body=new ReadableStream({
        async pull(controller){
          try{
            const index=useHead?0:Math.floor(position/file.chunkBytes),base=useHead?0:index*file.chunkBytes;
            const chunkSize=useHead?file.head.bytes:Math.min(file.chunkBytes,file.size-base),last=Math.min(range.end,base+chunkSize-1);
            const first=position-base,final=last-base;
            const hash=useHead?file.head.sha256:file.chunks[index];
            const source=new URL(useHead?'/_game/heads/'+hash+'.bin':file.direct?url.pathname:'/_game/chunks/'+hash+'.bin',origin);
            const bytes=await chunkRange(source.href,first,final,chunkSize,hash,abort.signal);
            if(abort.signal.aborted)throw abort.signal.reason;
            controller.enqueue(bytes);position=last+1;
            if(position>range.end){request.signal.removeEventListener('abort',relayAbort);controller.close()}
          }catch(error){request.signal.removeEventListener('abort',relayAbort);abort.abort();controller.error(error)}
        },
        cancel(){request.signal.removeEventListener('abort',relayAbort);abort.abort()}
      },{highWaterMark:0});
      return new Response(body,{status:range.status,headers});
    };
  }
  return {create,rangeFor,validate};
});
