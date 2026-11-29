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
