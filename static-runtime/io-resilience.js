(function(root){
  'use strict';
  const DEFAULT_TIMEOUT=20000;
  function timeout(promise,ms,onTimeout){
    let timer;
    return Promise.race([Promise.resolve().then(promise),new Promise((_,reject)=>{
      timer=setTimeout(()=>{try{onTimeout?.()}catch{}const e=Error('Local asset read timed out after '+ms+' ms');e.name='TimeoutError';reject(e)},ms);
    })]).finally(()=>clearTimeout(timer));
  }
  async function readWithTimeout(reader,ms=DEFAULT_TIMEOUT,onTimeout){
    return timeout(()=>reader.read(),ms,()=>{onTimeout?.();try{Promise.resolve(reader.cancel('read timeout')).catch(()=>{})}catch{}});
  }
  async function fetchOnce(url,init,options){
    const control=new AbortController(),external=init?.signal;
    const abort=()=>control.abort(external?.reason);
    if(external?.aborted)abort();else external?.addEventListener('abort',abort,{once:true});
    const cleanup=()=>external?.removeEventListener('abort',abort);
    let response;
    try{response=await timeout(()=>options.fetcher.call(root,url,{...init,signal:control.signal}),options.timeoutMs,()=>control.abort())}
    catch(error){cleanup();throw error}
    if(!response.body){cleanup();return response}
    const reader=response.body.getReader();
    const body=new ReadableStream({
      async pull(stream){
        try{const next=await readWithTimeout(reader,options.timeoutMs,()=>control.abort());
          if(next.done){cleanup();stream.close()}else stream.enqueue(next.value);
        }catch(error){cleanup();stream.error(error)}
      },
      cancel(reason){control.abort();cleanup();return reader.cancel(reason)}
    });
    return new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers});
  }
  async function fetchRetry(url,init={},options={}){
    const o={attempts:3,timeoutMs:DEFAULT_TIMEOUT,retryDelay:100,fetcher:root.fetch,...options};
    let error;
    for(let attempt=0;attempt<o.attempts;attempt++){
      try{
        const res=await fetchOnce(url,init,o);
        if(res.status<500&&res.status!==429)return res;
        error=Error('HTTP '+res.status+' for local asset');
        try{await res.body?.cancel()}catch{}
      }catch(e){error=e;if(init.signal?.aborted)throw e}
      if(attempt+1<o.attempts){o.onRetry?.(error,attempt+1);if(o.retryDelay)await new Promise(r=>setTimeout(r,o.retryDelay*(attempt+1)))}
    }
    throw error||Error('Local fetch failed');
  }
  // All bytes are validated before the caller writes or caches any of them.
  // A short stream is a failed transfer, never evidence that the asset shrank.
  async function exactRange(url,start,end,options={}){
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end-start+1>64*1048576)throw Error('Invalid local asset range');
    const o={attempts:3,timeoutMs:DEFAULT_TIMEOUT,retryDelay:100,fetcher:root.fetch,...options};
    let error;
    for(let attempt=0;attempt<o.attempts;attempt++){
      try{
        const res=await fetchRetry(url,{cache:'no-store',priority:o.priority||'high',headers:{Range:'bytes='+start+'-'+end}}, {...o,attempts:1});
        if(res.status!==206){try{await res.body?.cancel()}catch{}throw Error(res.status===200?'The static host must support HTTP byte ranges':'HTTP '+res.status+' for local asset range')}
        const match=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('Content-Range')||'');
        if(!match||+match[1]!==start||+match[2]!==end||!Number.isSafeInteger(+match[3])||+match[3]<=end||o.expectedSize!==undefined&&+match[3]!==o.expectedSize){try{await res.body?.cancel()}catch{}throw Error('Mismatched Content-Range for local asset')}
        const bytes=new Uint8Array(await res.arrayBuffer());
        if(bytes.length!==end-start+1)throw Error('Short local range response');
        o.onBytes?.(bytes.length);return bytes;
      }catch(e){error=e;if(attempt+1<o.attempts){o.onRetry?.(error,attempt+1);if(o.retryDelay)await new Promise(r=>setTimeout(r,o.retryDelay*(attempt+1)))}}
    }
    throw error;
  }
  function freshMemory(memory){
    // Pinned build uses memory64 (BigInt). Fall back only on an ABI TypeError
    // for memory32 callers; allocation/growth failures must not be swallowed.
    try{memory.grow(0n)}catch(error){if(!(error instanceof TypeError))throw error;memory.grow(0)}
    return memory.buffer;
  }
  function createScheduler({maxActive=6,maxSpeculative=4,maxLow=1}={}){
    const queued={demand:[],hint:[],low:[]},tasks=new Map();let active=0,speculative=0,low=0;
    function pump(){
      while(active<maxActive){
        const kind=queued.demand.length?'demand':speculative<maxSpeculative&&queued.hint.length?'hint':speculative<maxSpeculative&&low<maxLow&&queued.low.length?'low':null;
        if(!kind)return;
        const task=queued[kind].shift();task.started=true;active++;if(kind!=='demand')speculative++;if(kind==='low')low++;
        const finish=(ok,value)=>{active--;if(kind!=='demand')speculative--;if(kind==='low')low--;tasks.delete(task.key);if(ok)task.resolve(value);else task.reject(value);pump()};
        Promise.resolve().then(()=>task.work(kind)).then(value=>finish(true,value),error=>finish(false,error));
      }
    }
    function promote(key){const task=tasks.get(key);if(!task||task.started||task.kind==='demand')return;const q=queued[task.kind];q.splice(q.indexOf(task),1);task.kind='demand';queued.demand.push(task);pump()}
    function run(key,kind,work){
      if(!Object.hasOwn(queued,kind))throw Error('Invalid asset scheduler lane');
      const old=tasks.get(key);if(old){if(kind==='demand')promote(key);return old.promise}
      let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});const task={key,kind,work,resolve,reject,promise,started:false};
      tasks.set(key,task);queued[kind].push(task);pump();return promise;
    }
    return {run,promote,snapshot:()=>({active,speculative,low,queuedDemand:queued.demand.length,queuedHint:queued.hint.length,queuedLow:queued.low.length})};
  }
  const api={timeout,readWithTimeout,fetchRetry,exactRange,freshMemory,createScheduler};
  root.StandaloneIO=api;if(typeof module!=='undefined')module.exports=api;
})(globalThis);
