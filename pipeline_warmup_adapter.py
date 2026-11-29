"""Bound browser pipeline prewarming and isolate a stalled IndexedDB cache."""
from runtime_adapters import once


def adapt_pipeline_warmup(gpu):
    gpu = "importScripts('/pipeline-warmup.js');\n" + gpu
    gpu = once(gpu,
               'let AHEAD_MAX = isNode ? 1 : Math.max(2, Math.min(8, (self.navigator.hardwareConcurrency || 4) - 1));',
               "let AHEAD_MAX = isNode ? 1 : new URLSearchParams(self.location.search).get('low')==='1' ? 1 : Math.max(2, Math.min(8, (self.navigator.hardwareConcurrency || 4) - 1));")
    gpu = once(gpu, 'function aheadStep() {\n',
               'function aheadStep() {\n\tif(pipelinesPending>aheadInFlight)return; // demand compilation takes priority\n')
    gpu = once(gpu, "\t\tif (compileAhead(it[0], it[1]) === 'later') aheadLater.push(it);",
               "\t\ttry{if(compileAhead(it[0],it[1])==='later')aheadLater.push(it)}catch(error){logOnce('prewarm-'+it[1],'Unused pipeline recipe rejected: '+String(error?.message||error))}")
    gpu = once(gpu,
               'if (asyncPipelines) { aheadInFlight++; compileAsync(c, desc, vbReq, () => { aheadInFlight--; }); }',
               'if (asyncPipelines) { aheadInFlight++; compileAsync(c, desc, vbReq, () => { aheadInFlight--; if(c.ahead&&!c.p&&contentPipelines.get(key)===c)contentPipelines.delete(key); }); }')
    gpu = once(gpu, '\telse compileSync(c, desc, vbReq);\n\treturn \'done\';',
               "\telse {compileSync(c,desc,vbReq);if(c.ahead&&!c.p&&contentPipelines.get(key)===c)contentPipelines.delete(key)}\n\treturn 'done';")
    start = gpu.index('async function loadRecipes() {')
    end = gpu.index('// The new recipes of this session', start)
    gpu = gpu[:start] + r'''let standaloneWarmupLoad=null;
async function loadRecipes() {
  if(standaloneWarmupLoad)return standaloneWarmupLoad;
  const lowProfile=!isNode&&new URLSearchParams(self.location.search).get('low')==='1';
  standaloneWarmupLoad=StandalonePipelineWarmup.load({
    low:lowProfile,known:recipesKnown,key:recipeKey,
    enqueue:(rc,key)=>aheadList.push([rc,key]),
    local:()=>isNode?[]:StandalonePipelineWarmup.withDatabase(idbOpen,db=>idbList(db)),
    seed:async signal=>{
      if(isNode)return process.env.WGPU_PIPELINE_SEED?JSON.parse(require('fs').readFileSync(process.env.WGPU_PIPELINE_SEED,'utf8')):[];
      const response=await fetch(shaderUrl+(lowProfile?'/pipelines_low.json':'/pipelines.json'),{signal});
      return response.ok?await response.json():[];
    },
    report:message=>logLine('pipeline recipes: '+message)
  }).then(result=>{
    recipesSaved=result.local;
    logLine('pipeline recipes: '+result.local+' from this browser, '+result.seed+' in the seed, '+result.queued+' selected for bounded prewarm (limit '+result.limit+', '+AHEAD_MAX+' at a time)');
    return result;
  });
  return standaloneWarmupLoad;
}
''' + gpu[end:]
    start = gpu.index('async function saveRecipes() {')
    end = gpu.index('// ---- render pass + draw', start)
    gpu = gpu[:start] + r'''let standaloneRecipeSaving=false;
async function saveRecipes() {
  if(isNode||!recipesNew.length||standaloneRecipeSaving)return;
  standaloneRecipeSaving=true;
  const add=recipesNew.splice(0);
  try{
    recipesSaved=await StandalonePipelineWarmup.withDatabase(idbOpen,async db=>{
      const list=(await idbList(db)).concat(add);
      if(list.length>RECIPES_MAX)list.splice(0,list.length-RECIPES_MAX);
      await new Promise((resolve,reject)=>{
        const transaction=db.transaction('recipes','readwrite');
        transaction.objectStore('recipes').put(list,'list');
        transaction.oncomplete=resolve;transaction.onerror=()=>reject(transaction.error);transaction.onabort=()=>reject(transaction.error||Error('Pipeline cache transaction aborted'));
      });
      return list.length;
    });
  }catch(error){logOnce('idbsave','pipeline recipes not saved: '+String(error?.message||error))}
  finally{standaloneRecipeSaving=false}
}

''' + gpu[end:]
    return gpu
