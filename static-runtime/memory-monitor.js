(function(root){
  'use strict';let memory=null;
  const metrics={arenaMiB:null,inUseMiB:null,ioBytes:0,ioBudget:0,gpuArenaBytes:0,gpuRetiredBytes:0,lastError:'',fps:0,framesHeld:0};
  const channel=new BroadcastChannel('game-memory-'+root.StandaloneSession);
  channel.onmessage=e=>Object.assign(metrics,e.data);
  function message(data){
    if(data.ch==='game-log')for(const line of String(data.msg).split('\n')){
      const parsed=StandaloneMemory.parseMemoryLog(line);
      if(parsed.kind==='wasm-memory'){metrics.arenaMiB=parsed.arenaMiB;metrics.inUseMiB=parsed.inUseMiB}
      if(parsed.hardError)metrics.lastError=parsed.message;
    }
    if(data.ch==='game-crash')metrics.lastError=String(data.msg.text);
  }
  function snapshot(){const native=root.StandaloneNative?.status();return {...metrics,arenaMiB:native?.arenaMiB??metrics.arenaMiB,inUseMiB:native?.inUseMiB??metrics.inUseMiB,linearMiB:memory?Math.round(memory.buffer.byteLength/1048576):null}}
  root.StandaloneMemoryMonitor={attach:m=>memory=m,message,snapshot,trim:()=>channel.postMessage({trim:true})};
})(window);
