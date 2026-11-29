/* Bounded speculative pipeline metadata loading; on-demand draws remain authoritative. */
(function(root,factory){
  'use strict';const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;else root.StandalonePipelineWarmup=api;
})(typeof globalThis!=='undefined'?globalThis:self,function(){
  'use strict';
  const LOW_LIMIT=128,NORMAL_LIMIT=384,TIMEOUT_MS=1500;
  function deadline(promise,options={}){
    const set=options.setTimeout||setTimeout,clear=options.clearTimeout||clearTimeout;
    const ms=Number.isFinite(options.timeoutMs)&&options.timeoutMs>0?options.timeoutMs:TIMEOUT_MS;
    let timer;
    return new Promise((resolve,reject)=>{
      timer=set(()=>{try{options.onTimeout?.()}catch{}reject(Error('Pipeline cache operation timed out after '+ms+' ms'));},ms);
      Promise.resolve(promise).then(resolve,reject);
    }).finally(()=>clear(timer));
  }
  function withDatabase(open,operation,options={}){
    let db=null,closed=false,expired=false;
    function close(){if(db&&!closed){closed=true;try{db.close()}catch{}}}
    const work=Promise.resolve().then(open).then(value=>{
      db=value;
      if(expired){close();throw Error('Pipeline cache opened after its deadline');}
      return operation(db);
    }).finally(close);
    return deadline(work,{...options,onTimeout(){expired=true;close();options.onTimeout?.()}});
  }
  const numbers=(value,max)=>Array.isArray(value)&&value.length<=max&&value.every(Number.isFinite);
  function validRecipe(rc){
    return !!rc&&typeof rc==='object'&&!Array.isArray(rc)&&typeof rc.vs==='string'&&/^[a-f0-9]{16}$/i.test(rc.vs)&&
      typeof rc.ps==='string'&&(rc.ps===''||/^[a-f0-9]{16}$/i.test(rc.ps))&&Array.isArray(rc.el)&&rc.el.length<=32&&
      rc.el.every(el=>numbers(el,7)&&el.length===7&&el.every(Number.isSafeInteger)&&el[3]>=0&&el[3]<16)&&
      numbers(rc.st,16)&&rc.st.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=2048)&&
      Number.isInteger(rc.tp)&&rc.tp>=1&&rc.tp<=5&&['','uint16','uint32'].includes(rc.sf)&&
      (rc.b===null||numbers(rc.b,128))&&(rc.d===null||numbers(rc.d,32))&&(rc.r===null||numbers(rc.r,32))&&
      Array.isArray(rc.rt)&&rc.rt.length<=8&&rc.rt.every(f=>f===null||(typeof f==='string'&&f.length>0&&f.length<=64))&&
      [1,4].includes(rc.n)&&typeof rc.ds==='string'&&rc.ds.length<=64&&Number.isInteger(rc.ro)&&rc.ro>=0&&rc.ro<=3;
  }
  async function load(options){
    const limit=options.low?LOW_LIMIT:NORMAL_LIMIT,known=options.known||new Set();
    const result={local:0,seed:0,queued:0,invalid:0,duplicates:0,limit,failures:[]};
    function enqueue(list,kind){
      if(!Array.isArray(list)){result.invalid++;return;}
      result[kind]=list.length;
      for(const rc of list){
        if(result.queued>=limit)break;
        if(!validRecipe(rc)){result.invalid++;continue;}
        let key;try{key=options.key(rc)}catch{result.invalid++;continue;}
        if(typeof key!=='string'||key.length>16384){result.invalid++;continue;}
        if(known.has(key)){result.duplicates++;continue;}
        known.add(key);options.enqueue(rc,key);result.queued++;
      }
    }
    function start(kind,loader){
      const controller=typeof AbortController!=='undefined'?new AbortController():null;
      const work=Promise.resolve().then(()=>loader(controller?.signal));
      return deadline(work,{timeoutMs:options.timeoutMs,onTimeout:()=>controller?.abort(),setTimeout:options.setTimeout,clearTimeout:options.clearTimeout})
        .then(list=>enqueue(list,kind)).catch(error=>{const message=kind+': '+String(error?.message||error);result.failures.push(message);options.report?.(message)});
    }
    // Both begin before either is awaited. A ready seed is admitted immediately,
    // even if IndexedDB is blocked, and late results cannot exceed the budget.
    await Promise.all([start('local',options.local||(()=>[])),start('seed',options.seed||(()=>[]))]);
    return result;
  }
  return {LOW_LIMIT,NORMAL_LIMIT,TIMEOUT_MS,deadline,withDatabase,validRecipe,load};
});
