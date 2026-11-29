'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const memory = require('./static-runtime/game-memory.js');
const { MiB, ARENA_SIZE, cacheBudgetBytes, createAgedCache, isEmptyArena, createArenaRetirement, parseMemoryLog } = memory;

test('budgets are always bounded to 64..512 MiB, with conservative device defaults', () => {
  for (const value of [-100, 0, 1, 63, 64]) assert.equal(cacheBudgetBytes(value, 8), 64 * MiB);
  for (const value of [512, 768, 10000]) assert.equal(cacheBudgetBytes(value, 8), 512 * MiB);
  assert.equal(cacheBudgetBytes('192', 8), 192 * MiB);
  assert.equal(cacheBudgetBytes(64.5, 8), 64.5 * MiB);
  for (const value of [undefined, null, '', 'garbage', NaN, Infinity, {}, true]) {
    assert.equal(cacheBudgetBytes(value, 8), 256 * MiB);
    assert.equal(cacheBudgetBytes(value, 4), 128 * MiB);
    assert.equal(cacheBudgetBytes(value, 2), 64 * MiB);
  }
  assert.equal(cacheBudgetBytes(undefined, undefined), 128 * MiB);
});

test('cache expiry releases only its reference and leaves an active reader intact', () => {
  let time = 0;
  const map = new Map(), cache = createAgedCache(map, { now: () => time, maxAgeMs: 5000 });
  const original = new Uint8Array([3, 7, 11, 19]);
  cache.set('block', original);
  const reader = cache.get('block');
  assert.equal(reader, original);
  time = 4999; assert.equal(cache.prune().entriesRemoved, 0);
  time = 5000;
  assert.deepEqual(cache.prune(), { entriesRemoved: 1, bytesRemoved: 4, bytes: 0 });
  assert.equal(map.size, 0);
  assert.deepEqual([...reader], [3, 7, 11, 19]);
  reader[1] = 23; assert.equal(original[1], 23);
  assert.equal(original.buffer.byteLength, 4);
});

test('reads renew age and LRU position, while inspection does not renew age', () => {
  let time = 0;
  const cache = createAgedCache(new Map(), { now: () => time, maxAgeMs: 5000 });
  const a = new Uint8Array(1), b = new Uint8Array(2);
  cache.set('a', a); cache.set('b', b);
  time = 4000; assert.equal(cache.get('a'), a);
  assert.deepEqual([...cache.map.keys()], ['b', 'a']);
  time = 5000; assert.equal(cache.has('b'), true);
  cache.prune(); assert.equal(cache.has('b'), false); assert.equal(cache.get('a'), a);
  time = 10000; assert.equal(cache.get('a'), undefined); assert.equal(cache.bytes, 0);
});

test('budget trimming evicts LRU entries without touching values held by callers', () => {
  let time = 0;
  // Virtual byte accounting exercises a 64 MiB budget without allocating 100 MiB.
  const cache = createAgedCache(new Map(), { now: () => time, maxBytes: 1, sizeOf: value => value.cost });
  const a = { cost: 30 * MiB, data: new Uint8Array([1]) };
  const b = { cost: 30 * MiB, data: new Uint8Array([2]) };
  const c = { cost: 30 * MiB, data: new Uint8Array([3]) };
  assert.equal(cache.maxBytes, 64 * MiB);
  cache.set('a', a); cache.set('b', b); time++;
  assert.equal(cache.get('a'), a); cache.set('c', c);
  assert.deepEqual([...cache.map.keys()], ['a', 'c']);
  assert.equal(cache.bytes, 60 * MiB);
  assert.equal(b.data[0], 2);
  const oversized = { cost: 65 * MiB };
  assert.equal(cache.set('oversize', oversized), oversized);
  assert.equal(cache.get('oversize'), undefined);
  assert.deepEqual([...cache.map.keys()], ['a', 'c']);
});

test('replacement, oversize reads, deletion, and clearing keep byte accounting exact', () => {
  const cache = createAgedCache(new Map(), { sizeOf: value => value.cost });
  const a = { cost: MiB }, replacement = { cost: 3 * MiB }, huge = { cost: 513 * MiB };
  cache.set(0, a); cache.set(0, replacement);
  assert.equal(cache.bytes, 3 * MiB); assert.equal(cache.size, 1);
  assert.equal(cache.set('huge', huge), huge); assert.equal(cache.has('huge'), false);
  assert.equal(cache.get(0), replacement); assert.equal(cache.bytes, 3 * MiB);
  assert.equal(cache.delete('absent'), false); assert.equal(cache.delete(0), true); assert.equal(cache.bytes, 0);
  cache.set('x', a); cache.clear(); assert.equal(cache.map.size, 0); assert.equal(cache.bytes, 0);
});

test('initial entries are measured, TTL has a five-second floor, and invalid sizes fail clearly', () => {
  let time = 0;
  const data = new Uint8Array(10), map = new Map([['initial', data]]);
  const cache = createAgedCache(map, { now: () => time, maxAgeMs: 1, maxBytes: 900 * MiB });
  assert.equal(cache.bytes, 10); assert.equal(cache.maxAgeMs, 5000); assert.equal(cache.maxBytes, 512 * MiB);
  time = 5000; assert.equal(cache.get('initial'), undefined); assert.equal(data.byteLength, 10);
  assert.throws(() => cache.set('invalid', {}), TypeError);
  assert.throws(() => createAgedCache(new Map(), { sizeOf: () => -1 }).set(0, {}), TypeError);
});

function arena(free = [[0, ARENA_SIZE]]) {
  return { free, buf: { destroyed: false, destroy() { this.destroyed = true; } } };
}

test('only one canonical full-span free range proves an arena is entirely unused', () => {
  assert.equal(isEmptyArena(arena()), true);
  for (const free of [[], [[1, ARENA_SIZE]], [[0, ARENA_SIZE - 4]], [[0, ARENA_SIZE / 2], [ARENA_SIZE / 2, ARENA_SIZE / 2]], [[0, ARENA_SIZE], [0, 1]], [[-1, ARENA_SIZE]], [[0, Infinity]]]) {
    assert.equal(isEmptyArena(arena(free)), false);
  }
  assert.equal(isEmptyArena(null), false);
});

test('retirement requires submission, five idle seconds, and leaves one empty reusable slab', () => {
  let time = 0;
  const retired = createArenaRetirement({ now: () => time, idleMs: 1, keepEmpty: 0 });
  const a = arena(), b = arena(), active = arena([[4, ARENA_SIZE - 4]]), list = [a, b, active];
  assert.equal(retired.observe(list), 2);
  time = 4999; assert.deepEqual(retired.select(list, { afterSubmit: true }), []);
  time = 5000; assert.deepEqual(retired.select(list), []);
  assert.deepEqual(retired.select(list, { afterSubmit: 1 }), []);
  assert.deepEqual(retired.select(list, { afterSubmit: true }), [a]);
  assert.equal(list.length, 3); assert.equal(a.buf.destroyed, false); assert.equal(active.buf.destroyed, false);
  list.splice(list.indexOf(a), 1); a.buf.destroy();
  assert.deepEqual(retired.select(list, { afterSubmit: true }), []);
  assert.equal(b.buf.destroyed, false); assert.deepEqual(active.free, [[4, ARENA_SIZE - 4]]);
});

test('allocation/free activity restarts idle time even when the slab is empty again', () => {
  let time = 0;
  const retired = createArenaRetirement({ now: () => time });
  const a = arena(), spare = arena(), list = [a, spare];
  retired.observe(list);
  time = 4500; a.free = [[4, ARENA_SIZE - 4]]; retired.touch(a);
  time = 4600; a.free = [[0, ARENA_SIZE]]; retired.touch(a);
  time = 6000;
  assert.deepEqual(retired.select(list, { afterSubmit: true }), [spare]);
  list.splice(list.indexOf(spare), 1);
  const recent = arena(); list.push(recent); retired.touch(recent);
  time = 9599; assert.deepEqual(retired.select(list, { afterSubmit: true }), []);
  time = 9600; assert.deepEqual(retired.select(list, { afterSubmit: true }), [a]);
});

test('fragmented and allocated slabs survive repeated retirement passes; duplicate references cannot retire the keeper', () => {
  let time = 0;
  const retired = createArenaRetirement({ now: () => time });
  const keeper = arena(), active = arena([[4, ARENA_SIZE - 4]]), fragmented = arena([[0, 8], [16, ARENA_SIZE - 16]]);
  const list = [keeper, keeper, active, fragmented];
  retired.observe(list); time = 6000;
  assert.deepEqual(retired.select(list, { afterSubmit: true }), []);
  active.free = [[0, ARENA_SIZE]]; retired.observe(list);
  time = 10999; assert.deepEqual(retired.select(list, { afterSubmit: true }), [keeper]);
  // No destruction/removal occurred: the helper is a pure selector.
  assert.equal(keeper.buf.destroyed, false); assert.equal(fragmented.buf.destroyed, false);
});

test('WASM arena counters are informational, including stderr, and retain both numeric values', () => {
  const entry = parseMemoryLog('[wasm] mem: malloc arena 3072 MB (in use 1220 MB)', 'error');
  assert.deepEqual(entry, { kind: 'wasm-memory', severity: 'info', hardError: false,
    message: '[wasm] mem: malloc arena 3072 MB (in use 1220 MB)', arenaMiB: 3072, inUseMiB: 1220 });
  assert.equal(parseMemoryLog('malloc arena telemetry updated').hardError, false);
  assert.equal(parseMemoryLog('[wasm] mem: malloc arena no MB (in use 4 MB)').kind, 'other');
  assert.equal(parseMemoryLog('[wasm] mem: malloc arena 3072 MB (in use 1220 MB): OOM').hardError, true);
});

const extendedMemoryLine = '[wasm] mem: malloc arena 2398 MB (in use 2352 MB), game virtual 381/466 MB, resource virtual 518/768 MB, game physical 0/256 MB, resource physical 0/256 MB';
const expectedNativePools = {gameVirtual:{usedMiB:381,budgetMiB:466},resourceVirtual:{usedMiB:518,budgetMiB:768},gamePhysical:{usedMiB:0,budgetMiB:256},resourcePhysical:{usedMiB:0,budgetMiB:256}};

test('complete native pool counters retain all four pools and remain informational on stderr', () => {
  const entry = parseMemoryLog(extendedMemoryLine, 'error');
  assert.equal(entry.kind, 'wasm-memory');assert.equal(entry.severity, 'info');assert.equal(entry.hardError, false);
  assert.equal(entry.arenaMiB, 2398);assert.equal(entry.inUseMiB, 2352);assert.deepEqual(entry.nativePools, expectedNativePools);
  const decimal = parseMemoryLog(extendedMemoryLine.replace('518/768', '768.5/768'), 'fatal');
  assert.deepEqual(decimal.nativePools.resourceVirtual, {usedMiB:768.5,budgetMiB:768});
  assert.equal(decimal.hardError, false); // Reporting an over-budget pool remains useful telemetry.
});

test('native pool grammar does not hide malformed values, incomplete breakdowns or failure suffixes', () => {
  for (const line of [extendedMemoryLine + ': OOM', extendedMemoryLine + ', allocation failed', extendedMemoryLine + ' memory.grow failed']) {
    const parsed = parseMemoryLog(line);assert.equal(parsed.kind, 'memory-error', line);assert.equal(parsed.hardError, true, line);assert.equal(parsed.nativePools, undefined);
  }
  for (const line of [
    extendedMemoryLine + ', all good', extendedMemoryLine.replace(', resource physical 0/256 MB', ''),
    extendedMemoryLine.replace('game virtual', 'game Virtual'), extendedMemoryLine.replace('518/768', '-1/768'),
    extendedMemoryLine.replace('518/768', 'NaN/768'), extendedMemoryLine.replace('518/768', 'Infinity/768'),
    extendedMemoryLine.replace('518/768', '1e3/768'), extendedMemoryLine.replace('518/768', '9007199254740992/768'),
    extendedMemoryLine.replace('518/768', '9'.repeat(400)+'/768')
  ]) {
    const parsed = parseMemoryLog(line, 'error');assert.notEqual(parsed.kind, 'wasm-memory', line);assert.equal(parsed.hardError, true, line);assert.equal(parsed.nativePools, undefined);
  }
});

test('memory monitor exposes native pools in diagnostics without losing errors or leaking mutable state', () => {
  const context = vm.createContext({window:{StandaloneSession:'memory-fixture'},StandaloneMemory:memory,performance:{now:()=>10},BroadcastChannel:class{postMessage(){}}});
  vm.runInContext(fs.readFileSync(require.resolve('./static-runtime/memory-monitor.js'),'utf8'),context);
  const monitor = context.window.StandaloneMemoryMonitor;monitor.message({ch:'game-log',level:'error',msg:extendedMemoryLine});
  const snapshot = monitor.snapshot();assert.deepEqual(JSON.parse(JSON.stringify(snapshot.nativePools)),expectedNativePools);
  assert.equal(snapshot.arenaMiB,2398);assert.equal(snapshot.inUseMiB,2352);assert.equal(snapshot.lastError,'');
  snapshot.nativePools.resourceVirtual.usedMiB=0;assert.equal(monitor.snapshot().nativePools.resourceVirtual.usedMiB,518);
  monitor.message({ch:'game-log',msg:extendedMemoryLine+': OOM'});assert.match(monitor.snapshot().lastError,/OOM/);
  monitor.message({ch:'game-log',msg:'[wasm] mem: malloc arena 2400 MB (in use 2350 MB)'});
  assert.equal(monitor.snapshot().nativePools,null);assert.match(monitor.snapshot().lastError,/OOM/);
});

test('memory monitor selects the newer actual client sample or parsed counter and FPS does not refresh either', async () => {
  let time=0,arenaMiB=2398,inUseMiB=2352,fail=false;const channels=[];
  const shared={buffer:new SharedArrayBuffer(65536)},words=new Int32Array(shared.buffer,1024,64);
  const window={StandaloneSession:'freshness-fixture',dispatchEvent(){}},document={body:{dataset:{}}};
  const context=vm.createContext({window,document,CustomEvent:class{},StandaloneMemory:memory,Int32Array,Atomics,performance:{now:()=>time},
    BroadcastChannel:class{constructor(){channels.push(this)}postMessage(){}},
    setTimeout:resolve=>queueMicrotask(()=>{time+=40;if(!fail&&words[1]===8){words[22]=arenaMiB;words[23]=inUseMiB;words[24]=1}words[5]=1;Atomics.store(words,0,fail?-1:3);resolve()})});
  vm.runInContext(fs.readFileSync(require.resolve('./static-runtime/native-client.js'),'utf8'),context);
  vm.runInContext(fs.readFileSync(require.resolve('./static-runtime/memory-monitor.js'),'utf8'),context);
  const native=window.StandaloneNative,monitor=window.StandaloneMemoryMonitor;native.attach({memory:shared,block:1024});monitor.attach(shared);
  assert.equal(native.status().memorySampledAt,null);await native.run(8);assert.equal(native.status().memorySampledAt,40);
  assert.equal(monitor.snapshot().arenaMiB,2398);assert.equal(monitor.snapshot().memorySource,'native');
  time=80;monitor.message({ch:'game-log',msg:'[wasm] mem: malloc arena 2400 MB (in use 2355 MB)'});
  assert.equal(monitor.snapshot().arenaMiB,2400);assert.equal(monitor.snapshot().memorySampledAt,80);assert.equal(monitor.snapshot().memorySource,'console');
  time=120;channels[0].onmessage({data:{fps:30,framesHeld:0}});
  assert.equal(monitor.snapshot().arenaMiB,2400);assert.equal(monitor.snapshot().memorySampledAt,80);assert.equal(monitor.snapshot().fps,30);
  time=160;arenaMiB=2450;inUseMiB=2420;await native.run(8);
  assert.equal(monitor.snapshot().arenaMiB,2450);assert.equal(monitor.snapshot().inUseMiB,2420);assert.equal(monitor.snapshot().memorySampledAt,200);assert.equal(monitor.snapshot().memorySource,'native');
  time=240;monitor.message({ch:'game-log',msg:extendedMemoryLine+': OOM'});
  assert.equal(monitor.snapshot().memorySampledAt,200);assert.match(monitor.snapshot().lastError,/OOM/);
  time=280;await native.run(1);assert.equal(native.status().memorySampledAt,200);
  time=360;fail=true;await assert.rejects(native.run(8),/rejected/);assert.equal(native.status().memorySampledAt,200);
  assert.equal(monitor.snapshot().arenaMiB,2450);assert.match(monitor.snapshot().lastError,/OOM/);
  time=440;monitor.message({ch:'game-log',msg:'[wasm] mem: malloc arena 2460 MB (in use 2425 MB)'});
  assert.equal(monitor.snapshot().arenaMiB,2460);assert.equal(monitor.snapshot().memorySampledAt,440);assert.equal(monitor.snapshot().memorySource,'console');
});

test('untimestamped legacy native memory is a fallback only until console counters are known', () => {
  let time=0;const legacy={arenaMiB:2398,inUseMiB:2352},window={StandaloneSession:'legacy-fixture',StandaloneNative:{status:()=>legacy}};
  const context=vm.createContext({window,StandaloneMemory:memory,performance:{now:()=>time},BroadcastChannel:class{postMessage(){}}});
  vm.runInContext(fs.readFileSync(require.resolve('./static-runtime/memory-monitor.js'),'utf8'),context);
  const monitor=window.StandaloneMemoryMonitor;assert.equal(monitor.snapshot().arenaMiB,2398);assert.equal(monitor.snapshot().memorySampledAt,null);
  monitor.message({ch:'game-log',msg:'[wasm] mem: malloc arena 2400 MB (in use 2355 MB)'});
  assert.equal(monitor.snapshot().arenaMiB,2400);assert.equal(monitor.snapshot().memorySampledAt,0);
  for (const invalid of [undefined,null,NaN,Infinity,-1,'100']){legacy.memorySampledAt=invalid;time=100;assert.equal(monitor.snapshot().arenaMiB,2400);}
});

test('only actual failures or explicit error channels count as hard errors, not malloc mentions', () => {
  const failures = ['OOM: requested 16777216 bytes', 'out of memory allocating 1024 bytes', 'GPUOutOfMemoryError: 16777216 bytes', 'ERR_OUT_OF_MEMORY', 'malloc failed: 4096 bytes', 'malloc returned 0x0 for 128 bytes', 'allocation failed (65536)', 'Cannot enlarge memory arrays', 'memory.grow failed at 16384 pages', 'RuntimeError: memory access out of bounds'];
  for (const line of failures) {
    const result = parseMemoryLog(line);
    assert.equal(result.kind, 'memory-error', line); assert.equal(result.hardError, true, line);
  }
  for (const line of ['malloc 1024 bytes', 'malloc arena 4096 MB', 'memory.grow succeeded at 65536 pages', 'allocation complete', 'booming sound']) {
    assert.equal(parseMemoryLog(line).hardError, false, line);
  }
  assert.equal(parseMemoryLog('shader compilation failed', 'error').hardError, true);
  assert.equal(parseMemoryLog('cache budget lowered', 'warn').severity, 'warn');
});

test('the same dependency-free file loads as a classic worker global', () => {
  const source = fs.readFileSync(require.resolve('./static-runtime/game-memory.js'), 'utf8');
  const worker = vm.createContext({});
  vm.runInContext(source, worker);
  assert.equal(typeof worker.StandaloneMemory.createAgedCache, 'function');
  assert.equal(typeof worker.StandaloneMemory.createArenaRetirement, 'function');
  assert.equal(worker.StandaloneMemory.cacheBudgetBytes(768, 8), 512 * MiB);
  assert.equal(worker.StandaloneMemory.parseMemoryLog('[wasm] mem: malloc arena 4096 MB (in use 2048 MB)').hardError, false);
});
