(function(root){
  'use strict';
  const profiles={
    balanced:{label:'Balanced',low:'1',res:'1280x720',fps:'60',rscmb:'512',iomb:'128'},
    smooth:{label:'Smooth',low:'1',res:'960x540',fps:'30',rscmb:'384',iomb:'96'},
    quality:{label:'Quality',low:'0',res:'1600x900',fps:'60',rscmb:'768',iomb:'192'}
  };
  function configure(q,nav={}){
    const name=Object.hasOwn(profiles,q.get('profile'))?q.get('profile'):'balanced';
    const p=profiles[name],small=(nav.deviceMemory||4)<8;
    q.set('profile',name);
    for(const key of ['low','res','fps','rscmb','iomb'])if(!q.has(key))q.set(key,key==='rscmb'&&small?'384':p[key]);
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
  // Never replace the visible image with a frame that skipped a shader draw.
  // This tests completeness, not brightness: deliberate mission fades survive.
  function presentationGuard(){
    let previous=0,held=0,blockedAt=null;
    return {accept(skips,pending=1,now=performance.now()){
      const complete=skips===previous;previous=skips;
      if(complete||pending===0){blockedAt=null;return true}
      if(blockedAt===null)blockedAt=now;
      // A failed pipeline must never freeze all rendering indefinitely.
      if(now-blockedAt>=750)return true;
      held++;return false;
    },get held(){return held}};
  }
  const api={profiles,configure,select,presentationGuard};
  if(typeof module!=='undefined')module.exports=api;
  root.StandalonePerformance=api;
})(typeof window!=='undefined'?window:globalThis);
