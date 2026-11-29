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
        typeof file.type!=='string'||/[\r\n]/.test(file.type)||!/^[a-f0-9]{64}$/.test(file.sha256))throw Error('Invalid Pages file entry: '+name);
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
      const body=new ReadableStream({
        async pull(controller){
          try{
            const index=Math.floor(position/file.chunkBytes),base=index*file.chunkBytes;
            const chunkSize=Math.min(file.chunkBytes,file.size-base),last=Math.min(range.end,base+chunkSize-1);
            const first=position-base,final=last-base;
            const source=new URL('/_game/chunks/'+file.chunks[index]+'.bin',origin);
            const response=await fetcher(source.href,{headers:{Range:`bytes=${first}-${final}`},signal:abort.signal});
            if(response.status!==206||response.headers.get('Content-Range')!==`bytes ${first}-${final}/${chunkSize}`)throw Error('Static chunk range is unavailable: '+index);
            const bytes=new Uint8Array(await response.arrayBuffer());
            if(bytes.byteLength!==final-first+1)throw Error('Truncated static chunk: '+index);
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
