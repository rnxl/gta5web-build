(function(root){
  'use strict';
  // Pinned d045dd0637: SetGlobals stores these tables; IsValidGlobal reads
  // both and bounds-checks all 64 groups. Script values occupy eight bytes.
  function create(memory,layout={pointerTable:21477232,lengthTable:21477744}){
    function address(index){
      if(!Number.isInteger(index)||index<0||index>=16777216)throw Error('Invalid script global index');
      const view=new DataView(memory.buffer),group=index>>>18,slot=index&262143;
      if(layout.lengthTable+group*4+4>view.byteLength||layout.pointerTable+group*8+8>view.byteLength)throw Error('Script global tables are unavailable');
      const count=view.getUint32(layout.lengthTable+group*4,true),base=view.getBigUint64(layout.pointerTable+group*8,true);
      const ptr=base+BigInt(slot)*8n;
      if(!base||count>262144||slot>=count||ptr+8n>BigInt(view.byteLength))throw Error('Story script globals are not initialized');
      return Number(ptr);
    }
    return {read(index){return new DataView(memory.buffer).getInt32(address(index),true)},write(index,value){
      if(!Number.isInteger(value)||value<-2147483648||value>2147483647)throw Error('Invalid script integer');
      new DataView(memory.buffer).setInt32(address(index),value,true);
    }};
  }
  const api={create};if(typeof module!=='undefined')module.exports=api;else root.StandaloneScriptGlobals=api;
})(globalThis);
