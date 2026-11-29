"""Pinned I/O adaptations: strict transfers, fresh memory views and demand priority."""
from runtime_adapters import once


def adapt_io(io):
    io = "importScripts('/io-resilience.js');\n" + io
    io = once(io, 'memoryChannel.postMessage({ioBytes:memoryPolicy.bytes,ioBudget:MEM_MAX})', 'memoryChannel.postMessage({ioBytes:memoryPolicy.bytes,ioBudget:MEM_MAX,ioScheduler:blockScheduler.snapshot(),ioRetries:netStat.retries||0,ioReadFailures:netStat.failures||0})')
    start = io.index('async function fetchRetry(url, init) {')
    end = io.index('\nasync function sha1Hex', start)
    io = io[:start] + """async function fetchRetry(url, init) {
  return StandaloneIO.fetchRetry(url, init, {fetcher:fetch,onRetry:()=>{netStat.retries=(netStat.retries||0)+1}});
}""" + io[end:]
    start = io.index('async function fetchRangeRaw(f, start, end, onChunk, whole, low) {')
    end = io.index('\n// Makes sure blocks', start)
    io = io[:start] + """async function fetchRangeRaw(f, start, end, onChunk, whole, low) {
  const k=f.part?Math.floor(start/f.part):-1;
  if(f.part&&Math.floor(end/f.part)!==k){
    let got=0;
    for(let at=start;at<=end;){const last=Math.min(end,(Math.floor(at/f.part)+1)*f.part-1),offset=at-start;
      got+=await fetchRangeRaw(f,at,last,(chunk,pos)=>onChunk(chunk,offset+pos),false,low);at=last+1;}
    return got;
  }
  const shift=k>=0?k*f.part:0;
  const url=base+f.path.split('/').map(encodeURIComponent).join('/')+(k>=0?'.part'+k:'')+'?v='+encodeURIComponent(f.v);
  const bytes=await StandaloneIO.exactRange(url,start-shift,end-shift,{
    expectedSize:f.part?Math.min(f.part,f.size-shift):f.size,priority:low?'low':'high',fetcher:fetch,
    onBytes:n=>{report(n);tally(f,n)},onRetry:()=>{netStat.retries=(netStat.retries||0)+1}
  });
  onChunk(bytes,0);return bytes.length;
}
""" + io[end:]
    io = once(io, 'try { mem.grow(0); } catch (e) {}', 'StandaloneIO.freshMemory(mem);')
    io = once(io, 'mem = m.memory; HEAP32 = new Int32Array(mem.buffer); HEAPU8 = new Uint8Array(mem.buffer);', 'mem = m.memory; StandaloneIO.freshMemory(mem); HEAP32 = new Int32Array(mem.buffer); HEAPU8 = new Uint8Array(mem.buffer);')
    io = once(io, '\t\tHEAPU8.set(data.subarray(inBlock, inBlock + n), dst + done);', '\t\tfreshViews();\n\t\tif (!Number.isSafeInteger(dst+done+n) || dst+done+n>HEAPU8.length) throw new Error(\'Asset destination exceeds current WASM memory\');\n\t\tHEAPU8.set(data.subarray(inBlock, inBlock + n), dst + done);')
    # A normal queued hint used low=false; demand callers omit the parameter.
    # Reserve two of six active transfers for demand and promote joined hints.
    io = once(io, 'async function getMemBlock(id, block, low) {', "const blockScheduler=StandaloneIO.createScheduler();\nasync function getMemBlock(id, block, low) {")
    a=io.index('async function getMemBlock(');b=io.index('\nasync function readWithoutStore',a)
    block=io[a:b]
    block=once(block,'let p = memInflight.get(key);','let p = memInflight.get(key);\n\tif (p && low===undefined) blockScheduler.promote(key);')
    block=once(block,'p = (async () => {',"p = blockScheduler.run(key,low===undefined?'demand':low?'low':'hint',async (lane) => {")
    block=once(block,'false, low);',"false, lane==='low');")
    block=once(block,'\t\t})();','\t\t});')
    io=io[:a]+block+io[b:]
    # No silent shortening of an immutable package asset from a bad batch.
    io=once(io,'lens = sent.length === runs.length && sent.every((n, i) => n >= 0 && n <= runs[i].bytes) ? sent : runs.map((r) => r.bytes);',"if(sent.length!==runs.length || !sent.every((n,i)=>Number.isSafeInteger(n)&&n===runs[i].bytes)) throw new Error('Incomplete local batch ranges');\n\t\t\tlens=sent;")
    io=io.replace('await reader.read()', 'await StandaloneIO.readWithTimeout(reader)')
    io=io.replace('await counter.read()', 'await StandaloneIO.readWithTimeout(counter)')
    io=once(io, "log('[io] read failed: ' + e.message);", "log('[io] read failed: ' + e.message);\n\t\tnetStat.failures=(netStat.failures||0)+1;\n\t\tioHealth({source:'io',kind:'asset-read-failed',severity:'error',message:e.message,recovery:'reload',fatal:true});")
    io="""function ioHealth(message){
  try{const ch=ioHealth.channel||(ioHealth.channel=new BroadcastChannel('game-health-'+new URLSearchParams(self.location.search).get('session')));ch.postMessage(message)}catch{}
}
self.addEventListener('error',e=>ioHealth({source:'io',kind:'worker-error',severity:'error',message:e.message||'I/O worker failed',recovery:'reload',fatal:true}));
self.addEventListener('unhandledrejection',e=>ioHealth({source:'io',kind:'worker-rejection',severity:'error',message:String(e.reason?.message||e.reason),recovery:'reload',fatal:true}));
"""+io
    return io
