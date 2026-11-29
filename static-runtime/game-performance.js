(function(root){
  'use strict';
  const profiles={
    balanced:{label:'Balanced',low:'1',res:'1280x720',fps:'60',rscmb:'512',iomb:'128'},
    smooth:{label:'Smooth',low:'1',res:'960x540',fps:'30',rscmb:'512',iomb:'96'},
    quality:{label:'Quality',low:'0',res:'1600x900',fps:'60',rscmb:'768',iomb:'192'}
  };
  function configure(q,nav={}){
    const fallback=nav.deviceMemory&&nav.deviceMemory<=4?'smooth':'balanced';
    const name=Object.hasOwn(profiles,q.get('profile'))?q.get('profile'):fallback;
    const p=profiles[name];
    q.set('profile',name);
    for(const key of ['low','res','fps','rscmb','iomb'])if(!q.has(key))q.set(key,p[key]);
    // A 384 MiB native resource heap can evict the streamed road/building
    // working set while collision and dynamic entities remain. Preserve a
    // minimum 512 MiB even in saved URLs from older Smooth configurations.
    const resourceMiB=Number(q.get('rscmb'));
    if(!Number.isFinite(resourceMiB)||resourceMiB<512)q.set('rscmb','512');
    // The two-core engine pool has fewer workers/stacks and avoids the
    // four-core startup mutex wait observed during browser verification.
    if(!q.has('cores'))q.set('cores','2');
    if(!q.has('fixed'))q.set('fixed','1');
    if(!q.has('nocache'))q.set('nocache','1');
    return q;
  }
  function select(q,name){
    for(const key of ['low','res','fps','rscmb','iomb','cores','fixed','scale'])q.delete(key);
    q.set('profile',Object.hasOwn(profiles,name)?name:'balanced');return q;
  }
  // Compatibility for the earlier adapter. The generated current worker uses
  // game-presentation.js and validates the complete candidate and GPU health.
  // Time passing or an empty compilation queue never proves completeness.
  function presentationGuard(){
    let previous=0,held=0;
    return {accept(skips){
      const complete=skips===previous;previous=skips;
      if(complete)return true;
      held++;return false;
    },get held(){return held}};
  }
  const api={profiles,configure,select,presentationGuard};
  if(typeof module!=='undefined')module.exports=api;
  root.StandalonePerformance=api;
})(typeof window!=='undefined'?window:globalThis);
