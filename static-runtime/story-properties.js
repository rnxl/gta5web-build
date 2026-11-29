(function(root){
  'use strict';
  // Derived from this build's named main.ysc functions: GET_CHARACTER_FOR_PROPERTY,
  // GET_STAT_FOR_PROPERTY, UPDATE_PROPERTY_PURCHASE and BLIP_PROPERTY.
  const rows=[
    ['Towing Impound','TOWI',1],['Downtown Cab Co.','TAXI',1],['McKenzie Field Hangar','TRAF',2],
    ['Sonar Collections Dock','SOCO',145],['Los Santos Customs','CMSH',1],['Vinewood cinema','CINV',0],
    ['Downtown cinema','CIND',0],['Morningwood cinema','CINM',0],['Los Santos Golf Club','GOLF',145],
    ['Car Scrapyard','CSCR',145],['Smoke on the Water','WEED',1],['Tequi-la-la','BARTE',145],
    ['Pitchers','BARPI',145],['The Hen House','BARHE',145],['Hookies','BARHO',145],['Vanilla Unicorn','STRIP',145]
  ];
  const storageRows=Array.from({length:12},(_,i)=>({slot:12+i,owner:i%3,type:['Hangar','Marina','Helipad','Car garage'][Math.floor(i/3)]}));
  function create({globals,ex,memory,intPtr,hash}){
    let backup=null;
    function data(){
      if(globals.read(147630)!==16||globals.read(121193)!==16)throw Error('Story property tables are not initialized.');
      return rows.map(([label,key,restriction],i)=>{
        const index=147631+4*i,owner=globals.read(index),flags=globals.read(index+2);
        if(![0,1,2,145].includes(owner))throw Error('Unexpected Story property owner; no properties changed.');
        return {label,key,restriction,index,owner,flags,runtimeFlags:globals.read(121194+i)};
      });
    }
    function storageData(){
      const count=globals.read(155475);if(count<24||count>1024)throw Error('Story vehicle storage data is not initialized.');
      return storageRows.map(row=>({...row,index:155476+row.slot,flags:globals.read(155476+row.slot)}));
    }
    function statRead(key){
      const view=new DataView(memory.buffer);view.setInt32(Number(intPtr),0,true);
      if(!ex.trainer_stat_get_bool(hash('PROP_BOUGHT_'+key),intPtr,-1))throw Error('Property stat is not ready.');
      return !!view.getInt32(Number(intPtr),true);
    }
    function inspect(){const records=data(),storage=storageData();return {
      owned:records.filter(r=>r.owner!==145&&(r.flags&1)).length,
      controllerOwned:records.filter((r,i)=>i<15&&r.owner!==145&&(r.runtimeFlags&32)).length,
      stats:records.filter(r=>statRead(r.key)).length,
      owners:records.map(r=>r.owner),storageOwned:storage.filter(r=>r.flags&32).length,canUndo:!!backup
    }};
    function restore(snapshot){for(const r of snapshot.businesses){globals.write(r.index,r.owner);globals.write(r.index+2,r.flags);ex.trainer_stat_bool(hash('PROP_BOUGHT_'+r.key),r.stat?1:0,1)}for(const r of snapshot.storage)globals.write(r.index,r.flags)}
    function grant(){
      const before={businesses:data().map(r=>({...r,stat:statRead(r.key)})),storage:storageData()};
      const current=globals.read(129949);
      if(![0,1,2].includes(current))throw Error('Restore Michael, Franklin or Trevor before assigning properties.');
      try{
        for(const r of before.businesses){
          globals.write(r.index,r.owner!==145?r.owner:r.restriction===145?current:r.restriction);
          globals.write(r.index+2,r.flags|3);
          ex.trainer_stat_bool(hash('PROP_BOUGHT_'+r.key),1,1);
        }
        for(const r of before.storage)globals.write(r.index,r.flags|32);
        const result=inspect();if(result.owned!==16||result.stats!==16||result.storageOwned!==12)throw Error('The engine did not retain all property changes.');
        if(!backup)backup=before;return {...result,canUndo:true};
      }catch(error){restore(before);throw error}
    }
    function undo(){if(!backup)throw Error('No property changes to undo in this session.');restore(backup);backup=null;return inspect()}
    return {grant,undo,inspect};
  }
  const api={rows,storageRows,create};if(typeof module!=='undefined')module.exports=api;else root.StandaloneStoryProperties=api;
})(globalThis);
