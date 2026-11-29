// Exercise worker startup and failure reporting; no GTA engine binary is loaded.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(__dirname + '/loader.js', 'utf8');
function harness({ importError = false } = {}) {
  const workers = [], messages = [], imports = [], listeners = new Map();
  const self = { location: { origin: 'http://localhost:8000' }, addEventListener: (name, fn) => listeners.set(name, fn) };
  const context = {
    self, navigator: { hardwareConcurrency: 4 }, URLSearchParams,
    console: { log() {}, warn() {}, error() {} },
    Worker: class {
      constructor(url) { this.url = url; workers.push(this); }
      postMessage() {}
    },
    BroadcastChannel: class { postMessage(m) { messages.push(m); } },
    importScripts(url) { imports.push(url); if (importError) throw new Error('script not found'); },
    setTimeout() { throw new Error('A missing engine must not schedule retries'); },
    fetch: async () => { throw new Error('fetch not configured'); },
    WebAssembly: { instantiateStreaming: async () => { throw new Error('should not compile a 404'); } },
  };
  vm.runInNewContext(source, context, { filename: 'loader.js' });
  self.onmessage({ data: { base: '/b/8b0b5899ed', args: ['-wgpu'] } });
  const loaded = () => workers.forEach((w) => w.onmessage({ data: { loaded: true } }));
  return { workers, messages, imports, listeners, self, context, loaded };
}

test('engine script starts only after both worker scripts load', () => {
  const h = harness();
  h.workers[0].onmessage({ data: { loaded: true } });
  assert.equal(h.imports.length, 0);
  h.workers[1].onmessage({ data: { loaded: true } });
  assert.deepEqual(h.imports, ['/b/8b0b5899ed/game.js']);
});

test('GPU worker failures reach the progress channel', () => {
  const h = harness();
  h.workers[0].onerror({ message: 'script missing' });
  assert.match(h.messages.at(-1).error, /GPU worker failed: script missing/);
});

test('file worker failures reach the progress channel', () => {
  const h = harness();
  h.workers[1].onerror({ message: 'manifest missing' });
  assert.match(h.messages.at(-1).error, /File worker failed: manifest missing/);
});

test('engine import failures reach the progress channel', () => {
  const h = harness({ importError: true });
  h.loaded();
  assert.match(h.messages.at(-1).error, /Engine script failed: script not found/);
});

test('missing engine is reported without waiting through transient-server retries', async () => {
  const h = harness();
  let fetches = 0;
  h.context.fetch = async () => { fetches++; return { ok: false, status: 404 }; };
  h.loaded();
  h.self.Module.instantiateWasm({}, () => assert.fail('must not instantiate missing WASM'));
  await new Promise(setImmediate);
  assert.equal(fetches, 2); // Streaming attempt, then buffered fallback; no retry timers.
  assert.match(h.messages.at(-1).error, /game.wasm is missing.*__local\/setup/);
});

test('async startup rejections reach the progress channel', () => {
  const h = harness();
  h.listeners.get('unhandledrejection')({ reason: new Error('file initialization failed') });
  assert.match(h.messages.at(-1).error, /Engine startup failed.*file initialization failed/);
});
