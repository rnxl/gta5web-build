(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StandaloneMemory = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {
  'use strict';
  const MiB = 1048576, MIN_BUDGET_MIB = 64, MAX_BUDGET_MIB = 512;
  const MIN_IDLE_MS = 5000, DEFAULT_CACHE_AGE_MS = 30000, ARENA_SIZE = 16 * MiB;
  const clock = () => typeof performance !== 'undefined' ? performance.now() : Date.now();

  function finiteNumber(value) {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    if (typeof value === 'string' && !value.trim()) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  function cacheBudgetBytes(requestedMiB, deviceMemory) {
    const memory = finiteNumber(deviceMemory), requested = finiteNumber(requestedMiB);
    const fallback = memory !== null && memory >= 8 ? 256 : memory !== null && memory < 4 ? 64 : 128;
    return Math.floor(Math.max(MIN_BUDGET_MIB, Math.min(MAX_BUDGET_MIB, requested === null ? fallback : requested)) * MiB);
  }
  function idleDuration(value, fallback) {
    const number = finiteNumber(value);
    return number === null ? fallback : Math.max(MIN_IDLE_MS, number);
  }
  function dataSize(value) {
    const size = value && (typeof value.byteLength === 'number' ? value.byteLength : value.length);
    if (!Number.isSafeInteger(size) || size < 0) throw new TypeError('Cache values need a nonnegative byteLength or a sizeOf callback');
    return size;
  }

  // Own all mutations through this API; callers may inspect map/has without
  // touching its age. Entries stay raw Uint8Arrays, suitable for existing reads.
  // Deletion only drops the cache reference: it never detaches, zeros, shrinks,
  // transfers, or otherwise changes a value still held by an in-flight reader.
  function createAgedCache(map, options) {
    if (!(map instanceof Map)) throw new TypeError('createAgedCache requires a Map');
    options = options || {};
    const now = typeof options.now === 'function' ? options.now : clock;
    const sizeOf = typeof options.sizeOf === 'function' ? options.sizeOf : dataSize;
    const requested = finiteNumber(options.maxBytes);
    const maxBytes = cacheBudgetBytes(requested === null ? options.budgetMiB : requested / MiB, options.deviceMemory);
    const maxAgeMs = idleDuration(options.maxAgeMs, DEFAULT_CACHE_AGE_MS);
    const metadata = new Map();
    let bytes = 0;
    function measure(value) {
      const size = sizeOf(value);
      if (!Number.isSafeInteger(size) || size < 0) throw new TypeError('sizeOf must return a nonnegative safe integer');
      return size;
    }
    const started = now();
    for (const [key, value] of map) {
      const size = measure(value);
      metadata.set(key, { at: started, size }); bytes += size;
    }
    function remove(key) {
      const entry = metadata.get(key);
      if (!entry) return false;
      bytes -= entry.size; metadata.delete(key); map.delete(key); return true;
    }
    function prune(at) {
      if (at === undefined) at = now();
      let entriesRemoved = 0, bytesRemoved = 0;
      for (const [key, entry] of metadata) {
        if (at - entry.at >= maxAgeMs) {
          bytesRemoved += entry.size; entriesRemoved++; remove(key);
        }
      }
      // Map insertion order is the LRU order; no buffer contents are touched.
      while (bytes > maxBytes && map.size) {
        const key = map.keys().next().value, entry = metadata.get(key);
        bytesRemoved += entry.size; entriesRemoved++; remove(key);
      }
      return { entriesRemoved, bytesRemoved, bytes };
    }
    function touch(key, at) {
      const entry = metadata.get(key);
      if (!entry) return false;
      if (at === undefined) at = now();
      if (at - entry.at >= maxAgeMs) { remove(key); return false; }
      entry.at = at;
      const value = map.get(key); map.delete(key); map.set(key, value);
      return true;
    }
    prune(started);
    return {
      map, maxBytes, maxAgeMs,
      get bytes() { return bytes; },
      get size() { return map.size; },
      get(key, at) { return touch(key, at) ? map.get(key) : undefined; },
      has(key) { return map.has(key); },
      touch,
      set(key, value, at) {
        const size = measure(value);
        if (at === undefined) at = now();
        remove(key);
        // An oversized read remains usable by its caller, without evicting the
        // entire useful cache merely to insert a value that cannot be retained.
        if (size <= maxBytes) {
          map.set(key, value); metadata.set(key, { at, size }); bytes += size;
        }
        prune(at); return value;
      },
      delete: remove,
      clear() { map.clear(); metadata.clear(); bytes = 0; },
      prune
    };
  }

  // The existing allocator coalesces adjacent free ranges. Require that exact
  // canonical representation; a sum of free lengths could contain overlaps or
  // gaps and must never be used as evidence that live allocations are absent.
  function isEmptyArena(arena, arenaSize) {
    if (arenaSize === undefined) arenaSize = ARENA_SIZE;
    const free = arena && arena.free;
    return Number.isSafeInteger(arenaSize) && arenaSize > 0 && Array.isArray(free) && free.length === 1 &&
      Array.isArray(free[0]) && free[0].length === 2 && free[0][0] === 0 && free[0][1] === arenaSize;
  }

  // This helper selects; it does not destroy buffers, edit arrays, or adjust
  // accounting. Call touch(a) AFTER EVERY allocation/free to restart its idle
  // clock, then select only synchronously after recorded commands are submitted.
  // Remove each result from arenas before destroy(), without yielding in between.
  // Already submitted GPU work may retain backing storage until it completes.
  function createArenaRetirement(options) {
    options = options || {};
    const now = typeof options.now === 'function' ? options.now : clock;
    const arenaSize = options.arenaSize === undefined ? ARENA_SIZE : options.arenaSize;
    if (!Number.isSafeInteger(arenaSize) || arenaSize <= 0) throw new TypeError('arenaSize must be a positive safe integer');
    const idleMs = idleDuration(options.idleMs, MIN_IDLE_MS);
    const requestedKeep = finiteNumber(options.keepEmpty);
    const keepEmpty = requestedKeep === null ? 1 : Math.max(1, Math.floor(requestedKeep));
    const states = new WeakMap();
    function touch(arena, at) {
      if (!arena || typeof arena !== 'object') return;
      if (at === undefined) at = now();
      states.set(arena, { emptySince: isEmptyArena(arena, arenaSize) ? at : null });
    }
    function observe(arenas, at) {
      if (at === undefined) at = now();
      const seen = new Set(), empty = [];
      for (const arena of arenas) {
        if (!arena || typeof arena !== 'object' || seen.has(arena)) continue;
        seen.add(arena);
        if (!isEmptyArena(arena, arenaSize)) { states.set(arena, { emptySince: null }); continue; }
        let state = states.get(arena);
        if (!state || state.emptySince === null || at < state.emptySince) {
          state = { emptySince: at }; states.set(arena, state);
        }
        empty.push({ arena, emptySince: state.emptySince });
      }
      return empty;
    }
    return {
      arenaSize, idleMs, keepEmpty, touch,
      observe(arenas, at) { return observe(arenas, at).length; },
      select(arenas, boundary) {
        boundary = boundary || {};
        const at = boundary.now === undefined ? now() : boundary.now;
        const empty = observe(arenas, at);
        if (boundary.afterSubmit !== true) return [];
        const limit = Math.max(0, empty.length - keepEmpty);
        return empty.filter(entry => at - entry.emptySince >= idleMs)
          .sort((a, b) => a.emptySince - b.emptySince)
          .slice(0, limit).map(entry => entry.arena);
      }
    };
  }

  function parseMemoryLog(line, level) {
    const message = String(line == null ? '' : line).trim();
    // Native engine diagnostics may arrive over printErr/stderr. This exact
    // Bare counters and this pinned build's complete pool breakdown are
    // informational even on stderr. Anchor the entire known grammar so an OOM
    // or an arbitrary diagnostic suffix cannot be mistaken for a healthy line.
    const match = /^\[wasm\]\s+mem:\s+malloc arena (\d+(?:\.\d+)?) MB \(in use (\d+(?:\.\d+)?) MB\)(?:, game virtual (\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?) MB, resource virtual (\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?) MB, game physical (\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?) MB, resource physical (\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?) MB)?$/.exec(message);
    if (match) {
      const values = match.slice(1, match[3] === undefined ? 3 : 11).map(Number);
      if (values.every(value => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER)) {
        const entry = { kind: 'wasm-memory', severity: 'info', hardError: false, message, arenaMiB: values[0], inUseMiB: values[1] };
        if (match[3] !== undefined) {
          entry.nativePools = {};
          for (const [i, key] of ['gameVirtual', 'resourceVirtual', 'gamePhysical', 'resourcePhysical'].entries()) {
            entry.nativePools[key] = { usedMiB: values[2 + i * 2], budgetMiB: values[3 + i * 2] };
          }
        }
        return entry;
      }
    }
    const memoryError = /\bout[ -]+of[ -]+memory\b|\b(?:OOM|GPUOutOfMemoryError|OutOfMemoryError|ERR_OUT_OF_MEMORY)\b|\b(?:allocation|alloc) (?:failed|failure)\b|\bfailed to allocate\b|\b(?:cannot|could not|unable to) (?:enlarge|grow|allocate) (?:the )?memory\b|\bmalloc\b[^\n]{0,80}\b(?:failed|failure|returned (?:null|0x0|0))\b|\bmemory(?:\.| )grow\b[^\n]{0,80}\b(?:failed|failure)\b|\bmemory access out of bounds\b/i.test(message);
    const explicitError = /^(?:\[[^\]]*\]\s*)?(?:error|fatal|abort(?:ed)?|RuntimeError|RangeError)\s*:/i.test(message);
    const channelError = level === 'error' || level === 'fatal';
    const error = memoryError || explicitError || channelError;
    return { kind: memoryError ? 'memory-error' : error ? 'error' : 'other', severity: error ? 'error' : level === 'warn' || level === 'warning' ? 'warn' : 'info', hardError: error, message };
  }

  // WebAssembly linear memory has a high-water mark: reclaiming JS cache entries
  // or GPU slabs cannot shrink a live memory64 WebAssembly.Memory instance.
  return { MiB, MIN_BUDGET_MIB, MAX_BUDGET_MIB, MIN_IDLE_MS, ARENA_SIZE,
    cacheBudgetBytes, createAgedCache, isEmptyArena, createArenaRetirement, parseMemoryLog };
});
