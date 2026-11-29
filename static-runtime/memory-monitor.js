(function(root){
  'use strict';let memory=null,parsedMemoryAt=null;
  const metrics={arenaMiB:null,inUseMiB:null,nativePools:null,ioBytes:0,ioBudget:0,gpuArenaBytes:0,gpuRetiredBytes:0,lastError:'',fps:0,framesHeld:0};
  const channel=new BroadcastChannel('game-memory-'+root.StandaloneSession);
  channel.onmessage=e=>Object.assign(metrics,e.data);
  function message(data){
    if(data.ch==='game-log')for(const line of String(data.msg).split('\n')){
      const parsed=StandaloneMemory.parseMemoryLog(line,data.level);
      if(parsed.kind==='wasm-memory'){metrics.arenaMiB=parsed.arenaMiB;metrics.inUseMiB=parsed.inUseMiB;metrics.nativePools=parsed.nativePools||null;parsedMemoryAt=performance.now()}
      if(parsed.hardError)metrics.lastError=parsed.message;
    }
    if(data.ch==='game-crash')metrics.lastError=String(data.msg.text);
  }
  function snapshot(){
    const native=root.StandaloneNative?.status();
    const nativeAt=typeof native?.memorySampledAt==='number'&&Number.isFinite(native.memorySampledAt)&&native.memorySampledAt>=0?native.memorySampledAt:null;
    // Both timestamps use the page's performance clock. Old clients without a
    // timestamp remain a fallback until a parsed native counter has arrived.
    const useNative=native?.arenaMiB!=null&&native?.inUseMiB!=null&&(parsedMemoryAt===null||nativeAt!==null&&nativeAt>parsedMemoryAt);
    return {...metrics,nativePools:metrics.nativePools?Object.fromEntries(Object.entries(metrics.nativePools).map(([key,value])=>[key,{...value}])):null,
      arenaMiB:useNative?native.arenaMiB:metrics.arenaMiB,inUseMiB:useNative?native.inUseMiB:metrics.inUseMiB,
      memorySampledAt:useNative?nativeAt:parsedMemoryAt,memorySource:useNative?'native':parsedMemoryAt!==null?'console':null,
      linearMiB:memory?Math.round(memory.buffer.byteLength/1048576):null};
  }
  root.StandaloneMemoryMonitor={attach:m=>memory=m,message,snapshot,trim:()=>channel.postMessage({trim:true})};
})(window);
