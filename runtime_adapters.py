"""Fail-closed source adapters for the pinned engine's JS workers."""
def once(text, old, new):
    if text.count(old) != 1:
        raise ValueError('Pinned worker marker changed: ' + old[:100])
    return text.replace(old, new, 1)


def memory_workers(loader, gpu, io):
    loader = once(loader, "new Worker('/runtime/io_worker.js')", "new Worker('/runtime/io_worker.js?iomb=' + (m.ioCacheMB || 128) + '&session=' + encodeURIComponent(m.session || ''))")
    loader = once(loader, "const B = m.base || '';", "gq.set('session', m.session || '');\n\tconst B = m.base || '';")
    io = "importScripts('/game-memory.js');\n" + io
    old = 'const MEM_MAX = (() => { const g = (self.navigator && navigator.deviceMemory) || 4; return (g >= 8 ? 768 : g >= 4 ? 192 : 96) * 1048576; })();'
    io = once(io, old, """const MEM_MAX = StandaloneMemory.cacheBudgetBytes(new URLSearchParams(self.location.search).get('iomb'), navigator.deviceMemory);
const memoryPolicy = StandaloneMemory.createAgedCache(memCache, {maxBytes:MEM_MAX,maxAgeMs:30000});
const memoryChannel = new BroadcastChannel('game-memory-' + new URLSearchParams(self.location.search).get('session'));
function memoryReport(){memoryChannel.postMessage({ioBytes:memoryPolicy.bytes,ioBudget:MEM_MAX})}
setInterval(()=>{memoryPolicy.prune();memBytes=memoryPolicy.bytes;memoryReport()},5000);
memoryChannel.onmessage=e=>{if(e.data.trim){memoryPolicy.clear();memBytes=0;memoryReport()}};""")
    io = once(io, 'const hit = memCache.get(key);', 'const hit = memoryPolicy.get(key);')
    io = once(io, 'if (hit) { memCache.delete(key); memCache.set(key, hit); return hit; }', 'if (hit) return hit;')
    io = once(io, 'memCache.set(key, data); memBytes += data.length;\n\t\t\twhile (memBytes > MEM_MAX) { const old = memCache.keys().next().value; memBytes -= memCache.get(old).length; memCache.delete(old); }', 'memoryPolicy.set(key, data); memBytes = memoryPolicy.bytes;')
    gpu = "importScripts('/game-memory.js');\n" + gpu
    gpu = once(gpu, 'let arenaBytes = 0;', """let arenaBytes = 0;
const arenaRetirement = StandaloneMemory.createArenaRetirement({arenaSize:ARENA_SIZE,idleMs:5000,keepEmpty:1});
let retiredArenaBytes=0,lastMemoryReport=0;
const memoryChannel = new BroadcastChannel('game-memory-' + new URLSearchParams(self.location.search).get('session'));
function retireEmptyArenas(){
  for(const a of arenaRetirement.select(arenas,{afterSubmit:true})){
    arenas.splice(arenas.indexOf(a),1);arenaBytes-=ARENA_SIZE;retiredArenaBytes+=ARENA_SIZE;a.buf.destroy();
  }
  if(performance.now()-lastMemoryReport>1000){lastMemoryReport=performance.now();memoryChannel.postMessage({gpuArenaBytes:arenaBytes,gpuRetiredBytes:retiredArenaBytes})}
}""")
    gpu = once(gpu, 'return { arena: a, off: start };', 'arenaRetirement.touch(a);\n\t\t\treturn { arena: a, off: start };')
    gpu = once(gpu, '\n}\nconst relocQ = [], relocOld = [];', '\n\tarenaRetirement.touch(a);\n}\nconst relocQ = [], relocOld = [];')
    gpu = once(gpu, '\tusedInEncoder.clear();\n}', '\tusedInEncoder.clear();\n\tif (!encoder && !pass) retireEmptyArenas();\n}')
    gpu = once(gpu, 'shaderFramesHeld: standalonePresentation.held });', 'shaderFramesHeld: standalonePresentation.held }); memoryChannel.postMessage({fps:fpsOverlayN * 1000 / (tn - fpsOverlayT),framesHeld:standalonePresentation.held});')
    return loader, gpu, io


def native_workers(loader, glue, wasm_url='/runtime/game.wasm'):
    loader = loader.replace("B + '/game.wasm'", repr(wasm_url))
    loader = loader.replace("B + '/game.js'", "'/runtime/game.js'")
    loader = once(loader, '\t\t\tonExit: (code)', '\t\t\tonRuntimeInitialized: () => StandaloneNativeWorker.initialize(wasmExports,wasmMemory),\n\t\t\tonExit: (code)')
    glue = "importScripts('/native-worker.js');\n" + glue
    glue = once(glue, 'function getWasmImports(){assignWasmImports();', 'function getWasmImports(){assignWasmImports();StandaloneNativeWorker.wrap(wasmImports,()=>wasmExports);')
    # These workers normally block in their native entry point. Bootstrap is
    # delivered before main() starts them; the main worker alone pumps commands.
    glue = once(glue, 'var msgData=e.data;var cmd=msgData.cmd;', 'var msgData=e.data;if(msgData.trainerBootstrap){StandaloneNativeWorker.bootstrap(msgData.trainerBootstrap,wasmExports,wasmMemory);return}var cmd=msgData.cmd;')
    return loader, glue
