(function(root){
  'use strict';let words=null,memory=null,block=0,pending=false,lastError='',memorySampledAt=null;
  function attach(data){memory=data.memory;block=data.block;words=new Int32Array(memory.buffer,block,64);memorySampledAt=null;document.body.dataset.nativeBridge='attached';root.dispatchEvent(new CustomEvent('standalone:native-ready'))}
  function error(message){lastError=String(message)}
  async function run(op,arg=0,value=0,prepare){
    if(!words)throw Error('Direct mod bridge is still loading.');
    if(pending||Atomics.load(words,0)===2)throw Error('A direct mod command is still running.');
    pending=true;lastError='';
    try{
      if(prepare)prepare(new DataView(memory.buffer));
      Atomics.store(words,1,op);Atomics.store(words,2,arg|0);Atomics.store(words,3,value|0);Atomics.store(words,13,0);Atomics.store(words,0,1);
      const start=performance.now();
      while(performance.now()-start<25000){
        const status=Atomics.load(words,0);
        if(status===3){if(op===8)memorySampledAt=performance.now();return Atomics.load(words,5)}
        if(status===-1)throw Error(lastError||'The engine rejected the direct mod command.');
        await new Promise(resolve=>setTimeout(resolve,40));
      }
      throw Error('No response from the engine mod bridge.');
    }finally{pending=false;if(Atomics.load(words,0)!==2)Atomics.store(words,0,0)}
  }
  function status(){return words?{ticks:Atomics.load(words,6),moneyLocked:!!(Atomics.load(words,7)&1),pigeonGun:!!(Atomics.load(words,7)&2),pigeons:Atomics.load(words,20),wallets:[16,17,18].map(i=>Atomics.load(words,i)),arenaMiB:Atomics.load(words,24)?Atomics.load(words,22):null,inUseMiB:Atomics.load(words,24)?Atomics.load(words,23):null,memorySampledAt,properties:Atomics.load(words,29)?{owned:Atomics.load(words,26),controllerOwned:Atomics.load(words,27),stats:Atomics.load(words,28),storageOwned:Atomics.load(words,31),canUndo:!!Atomics.load(words,30),owners:Array.from({length:16},(_,i)=>Atomics.load(words,32+i))}:null}:null}
  function hash(text){let h=0;for(const c of text.toLowerCase()){h=(h+c.charCodeAt(0))>>>0;h=(h+(h<<10))>>>0;h^=h>>>6}h=(h+(h<<3))>>>0;h^=h>>>11;return(h+(h<<15))|0}
  async function position(){await run(13);const view=new DataView(memory.buffer);return {sequence:Atomics.load(words,48),ped:Atomics.load(words,49),position:[0,8,16].map(n=>view.getFloat64(block+1024+n,true))}}
  function requireDiagnostics(){if(new URLSearchParams(root.location?.search||'').get('diagnostics')!=='1')throw Error('Driving route controls require diagnostics=1.');}
  async function driveTo(target,speed=14){
    requireDiagnostics();
    if(!Array.isArray(target)||target.length!==3||!target.every(n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=100000))throw TypeError('Route target must contain three finite world coordinates within ±100000.');
    if(typeof speed!=='number'||!Number.isFinite(speed)||speed<=0||speed>50)throw RangeError('Route speed must be greater than zero and at most 50 m/s.');
    const vector=target.slice();
    return run(14,0,0,view=>{vector.forEach((n,i)=>view.setFloat64(block+1152+i*8,n,true));view.setFloat64(block+1176,speed,true)});
  }
  async function stopRoute(){requireDiagnostics();return run(15);}
  async function setHeading(degrees){
    requireDiagnostics();if(typeof degrees!=='number'||!Number.isFinite(degrees))throw TypeError('Heading must be finite degrees.');
    return run(16,0,0,view=>view.setFloat64(block+1184,((degrees%360)+360)%360,true));
  }
  root.StandaloneNative={attach,error,run,status,hash,position,driveTo,stopRoute,setHeading};
})(window);
