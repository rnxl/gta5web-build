"""Pin and download the live browser build for a standalone static WASM package."""
import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import shutil
import threading
import time
from runtime_adapters import memory_workers, native_workers
from wasm_native_bridge import build_native_module
from model_catalog import build_catalog
from gpu_health_adapter import adapt_gpu_health
from presentation_adapter import adapt_presentation
from io_resilience_adapter import adapt_io
from canvas_lifecycle_adapter import adapt_loader, adapt_page
from session_adapter import scope_engine_channels, scope_page_channels, scope_worker_channels
from shader_overrides import install_shader_overrides
from ms_depth_shader_adapter import adapt_ms_depth_shaders
from frame_capture_adapter import adapt_frame_capture
from road_spawn_adapter import adapt_road_spawn
from audio_adapter import adapt_page as adapt_audio_page
from pipeline_warmup_adapter import adapt_pipeline_warmup
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

BASE = Path(__file__).resolve().parent
ORIGIN = 'https://playgta5.com'
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
KNOWN_STALE_HTML = {'/data/common/non_final/www/parser/psomismatch.html',
                    '/data/common/non_final/www/parser/schemas.html'}


class Snapshot:
    def __init__(self, output, workers):
        self.output = output.resolve()
        self.output.mkdir(parents=True, exist_ok=True)
        self.workers = workers
        self.lock = threading.Lock()
        self.records = {}
        self.transferred = 0
        self.failures = []
        self.completed = 0
        self.started = time.monotonic()
        self.journal = self.output / 'download-records.jsonl'
        if self.journal.exists():
            for line in self.journal.read_text(encoding='utf-8').splitlines():
                try:
                    record = json.loads(line)
                    self.records[record['path']] = record
                except (ValueError, KeyError):
                    pass

    def request(self, path, offset=0):
        headers = {'User-Agent': UA, 'Accept-Encoding': 'identity'}
        if offset:
            headers['Range'] = 'bytes=%d-' % offset
        return urlopen(Request(ORIGIN + path, headers=headers), timeout=45)

    def metadata(self, path):
        for attempt in range(6):
            try:
                with self.request(path) as response:
                    return response.read()
            except OSError:
                if attempt == 5:
                    raise
                time.sleep(min(8, 2 ** attempt))

    def download(self, task):
        name, size, query = task
        relative = Path(name.lstrip('/'))
        if relative.drive or '..' in relative.parts or '\\' in name:
            raise ValueError('Unsafe snapshot path: ' + name)
        target = self.output / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        previous = self.records.get(name)
        if previous and previous.get('query', '') == query and target.is_file() and target.stat().st_size == previous['bytes']:
            with self.lock:
                self.completed += 1
            return
        partial = target.with_name(target.name + '.download')
        error = ''
        for attempt in range(6):
            try:
                offset = partial.stat().st_size if partial.exists() and name not in KNOWN_STALE_HTML else 0
                source_query = query + ('&whole=1' if name in KNOWN_STALE_HTML else '')
                with self.request(quote(name, safe='/') + source_query, offset) as response:
                    if response.status != 206:
                        offset = 0
                    elif not response.headers.get('Content-Range', '').startswith('bytes %d-' % offset):
                        raise ValueError('Invalid resume response')
                    if 'text/html' in response.headers.get('Content-Type', '') and not name.endswith(('.html', '.htm')):
                        raise ValueError('Server returned HTML for an asset')
                    expected = response.headers.get('Content-Length')
                    expected = int(expected) + offset if expected is not None else None
                    with partial.open('ab' if offset else 'wb') as output:
                        while chunk := response.read(256 * 1024):
                            output.write(chunk)
                            with self.lock:
                                self.transferred += len(chunk)
                actual = partial.stat().st_size
                if expected is not None and actual != expected:
                    raise ValueError('Truncated HTTP body: %d != %d' % (actual, expected))
                drift = size is not None and actual != size
                if drift and not (name in KNOWN_STALE_HTML and actual < 65536):
                    raise ValueError('Manifest size mismatch: %d != %d' % (actual, size))
                with partial.open('rb') as source:
                    digest = hashlib.file_digest(source, 'sha256').hexdigest()
                if name.endswith('/game.wasm'):
                    with partial.open('rb') as source:
                        if source.read(8) != b'\0asm\1\0\0\0':
                            raise ValueError('Invalid WASM signature')
                partial.replace(target)
                record = {'path': name, 'bytes': actual, 'sha256': digest, 'query': query}
                if drift:
                    record['source_manifest_bytes'] = size
                    record['source_query'] = source_query
                with self.lock:
                    self.records[name] = record
                    self.completed += 1
                    with self.journal.open('a', encoding='utf-8') as journal:
                        journal.write(json.dumps(record) + '\n')
                return
            except (OSError, ValueError) as exc:
                error = str(exc)
                if isinstance(exc, HTTPError) and exc.code == 416:
                    partial.unlink(missing_ok=True)
                if attempt < 5:
                    time.sleep(min(8, 2 ** attempt))
        with self.lock:
            self.failures.append({'path': name, 'error': error})
        print('FAILED ' + name + ': ' + error, flush=True)

    def write_state(self, tasks, build, complete=False):
        elapsed = time.monotonic() - self.started
        state = {'build': build, 'ready': complete and not self.failures,
                 'completed': self.completed, 'total': len(tasks),
                 'downloaded_this_run': self.transferred,
                 'expected_bytes': sum(size or 0 for _, size, _ in tasks),
                 'MiB_s': round(self.transferred / max(1, elapsed) / 1048576, 2),
                 'elapsed_seconds': round(elapsed), 'failures': self.failures,
                 'source': ORIGIN, 'validation': 'Download and SHA-256 inventory; browser gameplay requires a separate check.'}
        temporary = self.output / 'package-state.json.tmp'
        temporary.write_text(json.dumps(state, indent=2), encoding='utf-8')
        temporary.replace(self.output / 'package-state.json')
        return state


def build_page(page):
    old = "if ('serviceWorker' in navigator) for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();"
    if page.count(old) != 1:
        raise ValueError('Live service-worker cleanup changed; review the page before adapting it')
    page = page.replace(old, "if ('serviceWorker' in navigator) for (const r of await navigator.serviceWorker.getRegistrations()) if (!r.active?.scriptURL.endsWith('/standalone-sw.js')) await r.unregister();")
    page = re.sub(r'<script\b[^>]*\bsrc=[\"\']https://static\.cloudflareinsights\.com/[^>]*></script>', '', page)
    page, n = re.subn(r"const RV_URL = [^;]+;", "const RV_URL = '';", page)
    if n != 1:
        raise ValueError('Live rendezvous configuration changed')
    page = page.replace("const isMode = (act) => act === 'story' || act === 'sandbox' || act === 'multi';",
                        "const isMode = (act) => act === 'story' || act === 'sandbox';")
    page = re.sub(r'const raw = "(?:\\.|[^"\\])*";', 'const raw = "";', page, count=1)
    page = re.sub(r"hudTip = 'click the game to capture the mouse[^\n]+", "hudTip = '';", page, count=1)
    page = page.replace('''if (lowMemory) hud.textContent = 'Low-memory device (' + (navigator.deviceMemory || '?') + ' GB reported): close other tabs. If the tab shows "Aw, Snap!" or SIGILL it ran out of memory.';''',
                        "if (lowMemory) hud.textContent = 'Loading the low graphics profile…';")
    page = page.replace("new Worker(BASE + '/loader.js')", "new Worker('/runtime/loader.js')")
    marker = '\n\t// Input tracing:'
    if 'function installInput(memory, block, hasVsync)' in page:
        start = page.index(marker, page.index('function installInput(memory, block, hasVsync)'))
        end = page.index('\n</script>', start)
        if not page[start:end].rstrip().endswith('}'):
            raise ValueError('Unexpected upstream input-function ending')
        page = page[:start] + '''
    const trace = (msg) => postLog('[page input] ' + msg);
    window.StandaloneInput.controller = window.StandaloneInput.install({
        canvas, keys, words: w, text: U16, vk: VK, size: () => [W, H], trace
    });
    window.dispatchEvent(new CustomEvent('standalone:input-ready'));
}
''' + page[end:]
    page = page.replace('<head>', '''<head>
<script>if (!navigator.serviceWorker?.controller || !crossOriginIsolated) location.replace('/index.html' + location.search);</script>
<script>window.StandaloneSession = crypto.randomUUID();</script>
<link rel="stylesheet" href="/game-shell.css">
<script src="/game-performance.js"></script>
<script src="/game-controls.js"></script>
<script src="/game-memory.js"></script>
<script src="/native-client.js"></script>
<script src="/story-properties.js"></script>
<script src="/memory-monitor.js"></script>
<script src="/game-shell.js" defer></script>
<script src="/screen-awake.js" defer></script>
<script src="/game-menu.js" defer></script>
<script src="/driving-test.js" defer></script>
<script src="/frame-capture-page.js" defer></script>''', 1)
    page = page.replace('if (ev.data.engineMsg)', 'if (ev.data.nativeBridge) { StandaloneNative.attach(ev.data.nativeBridge); return; }\n\t\tif (ev.data.nativeError) { StandaloneNative.error(ev.data.nativeError); return; }\n\t\tif (ev.data.engineMsg)')
    page = page.replace('rscMB: +(q.get', "ioCacheMB: +(q.get('iomb') || 128),\n\t\trscMB: +(q.get")
    page = page.replace('ioCacheMB: +(q.get', 'session: window.StandaloneSession,\n\t\tioCacheMB: +(q.get')
    page = page.replace('function installInput(memory, block, hasVsync) {', 'function installInput(memory, block, hasVsync) {\n    StandaloneMemoryMonitor.attach(memory);')
    page = page.replace('const fromEngine = (d) => {', 'const fromEngine = (d) => { StandaloneMemoryMonitor.message(d);')
    return page


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError('Pinned runtime changed; cannot adapt marker: ' + old[:90])
    return text.replace(old, new, 1)


def adapt_workers(loader, gpu, io):
    loader = replace_once(loader, "new Worker(B + '/wgpu_worker.js'", "new Worker('/runtime/wgpu_worker.js'")
    loader = replace_once(loader, "new Worker(B + '/io_worker.js')", "new Worker('/runtime/io_worker.js')")
    gpu = replace_once(gpu, "'use strict';", "'use strict';\nimportScripts('/game-performance.js');\nconst standalonePresentation = StandalonePerformance.presentationGuard();")
    gpu = replace_once(gpu, 'if (t && canvasCtx) {', 'if (t && canvasCtx && standalonePresentation.accept(pendingSkips, pipelinesPending, performance.now())) {')
    gpu = replace_once(gpu, 'fpsChannel.postMessage({ fps: fpsOverlayN * 1000 / (tn - fpsOverlayT) });',
                       'fpsChannel.postMessage({ fps: fpsOverlayN * 1000 / (tn - fpsOverlayT), shaderFramesHeld: standalonePresentation.held });')
    # A static package never has the upstream host's pre-gzipped batch cache.
    io = replace_once(io, "if (compressed && bv && self.crypto && crypto.subtle && typeof DecompressionStream !== 'undefined') {", 'if (false) { // standalone: use the local batch adapter directly')
    loader, gpu, io = memory_workers(loader, gpu, io)
    return {'loader.js': loader, 'wgpu_worker.js': gpu, 'io_worker.js': io}


def install_runtime(output, build):
    output = Path(output)
    original = output / 'b' / build
    workers = adapt_workers(*[(original / name).read_text(encoding='utf-8') for name in ['loader.js', 'wgpu_worker.js', 'io_worker.js']])
    (output / 'runtime').mkdir(exist_ok=True)
    binding_report = output / 'runtime/native-bindings.json'
    pending_module = output / 'runtime/game.next.wasm'
    build_native_module(original / 'game.wasm', pending_module, binding_report)
    report = json.loads(binding_report.read_text())
    module_name = 'game-' + report['output_sha256'] + '.wasm'
    pending_module.replace(output / 'runtime' / module_name)
    report['module_file'] = module_name
    binding_report.write_text(json.dumps(report, indent=2), encoding='utf-8')
    workers['loader.js'], workers['game.js'] = native_workers(workers['loader.js'], (original / 'game.js').read_text(encoding='utf-8'), '/runtime/' + module_name)
    # Each adapter verifies its pinned source markers. Presentation runs last so
    # its frame transaction also covers the GPU health/resource safety changes.
    workers['wgpu_worker.js'] = adapt_frame_capture(adapt_ms_depth_shaders(adapt_presentation(adapt_pipeline_warmup(adapt_gpu_health(workers['wgpu_worker.js'])))))
    workers['io_worker.js'] = adapt_io(workers['io_worker.js'])
    workers['loader.js'] = adapt_loader(workers['loader.js'])
    workers['loader.js'], workers['game.js'] = scope_engine_channels(workers['loader.js'], workers['game.js'])
    for name in ['wgpu_worker.js', 'io_worker.js']:
        workers[name] = scope_worker_channels(workers[name])
    for name, text in workers.items():
        (output / 'runtime' / name).write_text(text, encoding='utf-8')
    for source in (BASE / 'static-runtime').iterdir():
        if source.is_file():
            if source.name=='native-worker.js':
                (output/source.name).write_text(adapt_road_spawn(source.read_text(encoding='utf-8')),encoding='utf-8')
            else:
                shutil.copyfile(source, output / source.name)
    # Retain pinned downloaded shaders byte for byte; repaired sources and their
    # index live alongside the derived workers. Packs keep their original URLs.
    derived_shaders = output / 'runtime/shaders'
    derived_shaders.mkdir(exist_ok=True)
    source_index = original / 'shaders/index.json'
    shutil.copyfile(source_index, derived_shaders / 'index.json')
    repaired = install_shader_overrides(derived_shaders)
    shader_report = {'source_index_sha256': hashlib.sha256(source_index.read_bytes()).hexdigest(),
                     'files': [{'path': file.relative_to(output).as_posix(), 'bytes':file.stat().st_size,
                                'sha256': hashlib.sha256(file.read_bytes()).hexdigest()} for file in repaired]}
    (output / 'runtime/shader-overrides.json').write_text(json.dumps(shader_report, indent=2), encoding='utf-8')
    (output / 'play.html').write_text(scope_page_channels(adapt_audio_page(adapt_page(build_page((output / 'source-page.html').read_text(encoding='utf-8'))))), encoding='utf-8')
    (output / 'models.json').write_text(json.dumps(build_catalog(output / 'data'), separators=(',', ':')), encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=BASE / 'standalone')
    parser.add_argument('--workers', type=int, default=24)
    parser.add_argument('--runtime-only', action='store_true', help='download engine/control files but not game data')
    parser.add_argument('--refresh-runtime', action='store_true', help='update an existing package without redownloading or rehashing its game assets')
    options = parser.parse_args()
    if options.refresh_runtime:
        lock = json.loads((options.output / 'source-lock.json').read_text(encoding='utf-8'))
        install_runtime(options.output, lock['build'])
        print('Updated standalone runtime, controls, trainer and performance settings.')
        return 0
    if not 1 <= options.workers <= 96:
        parser.error('workers must be between 1 and 96')
    snap = Snapshot(options.output, options.workers)
    pinned = snap.output / 'source-lock.json'
    if pinned.exists():
        lock = json.loads(pinned.read_text(encoding='utf-8'))
        build = lock['build']
        page = (snap.output / 'source-page.html').read_text(encoding='utf-8')
        manifest = json.loads((snap.output / 'data/manifest.json').read_text(encoding='utf-8'))
    else:
        page = snap.metadata('/').decode('utf-8')
        builds = set(re.findall(r'/b/([0-9a-f]{10})', page))
        if len(builds) != 1:
            raise ValueError('Cannot identify one live build')
        build = builds.pop()
        manifest = json.loads(snap.metadata('/data/manifest.json'))
        (snap.output / 'data').mkdir(exist_ok=True)
        (snap.output / 'source-page.html').write_text(page, encoding='utf-8')
        (snap.output / 'data/manifest.json').write_text(json.dumps(manifest, separators=(',', ':')), encoding='utf-8')
        pinned.write_text(json.dumps({'build': build, 'version': manifest['version'], 'source': ORIGIN}, indent=2), encoding='utf-8')
    prefix = '/b/' + build
    shaders = json.loads(snap.metadata(prefix + '/shaders/index.json'))
    shader_path = snap.output / (prefix + '/shaders/index.json').lstrip('/')
    shader_path.parent.mkdir(parents=True, exist_ok=True)
    shader_path.write_text(json.dumps(shaders, separators=(',', ':')), encoding='utf-8')
    tasks = [(prefix + '/' + name, None, '') for name in
             ['game.wasm', 'loader.js', 'game.js', 'io_worker.js', 'wgpu_worker.js', 'net_worker.js',
              'audio-worklet.js', 'shaders/pipelines.json', 'shaders/pipelines_low.json']]
    tasks += [('/data/' + name, None, '') for name in ['bootset.json', 'bootset_low.json']]
    tasks += [(prefix + '/shaders/' + p['file'], p['bytes'], '') for p in shaders['_packs']]
    for key, rec in shaders.items():
        if isinstance(rec, dict) and rec.get('ok') and not rec.get('p'):
            tasks.append((prefix + '/shaders/' + key + '.wgsl', None, ''))
            if rec.get('consts'):
                tasks.append((prefix + '/shaders/' + key + '.consts.json', None, ''))
    art = ['beach_bg', 'beach_fg'] + ['ls%d_background' % i for i in range(17)]
    art += ['ls%d_foreground' % i for i in range(17) if i != 12]
    art += ['ls1_foreground_franklin', 'ls2_foreground_chop', 'ls12_foreground_michael']
    tasks += [(prefix + '/title/art/' + name + '.webp', None, '') for name in art]
    tasks += [(prefix + '/title/' + name, None, '') for name in ['logo.png', 'spinner.png', 'chalet.woff']]
    if not options.runtime_only:
        fv = manifest.get('fv', {})
        for name, size, *_ in manifest['files']:
            query = '?v=' + quote(fv.get(name, manifest['version']))
            part = manifest.get('parts', {}).get(name, 0)
            if part:
                tasks += [('/data/' + name + '.part%d' % i, min(part, size - i * part), query)
                          for i in range((size + part - 1) // part)]
            else:
                tasks.append(('/data/' + name, size, query))
    if len({name.casefold() for name, _, _ in tasks}) != len(tasks):
        raise ValueError('Case collision or duplicate download path')
    (snap.output / 'play.html').write_text(build_page(page), encoding='utf-8')
    for name in ['index.html', 'standalone-sw.js', 'static-server.cjs', '_headers', 'Start-Static.cmd', 'README.txt',
                 'game-controls.js', 'game-shell.js', 'game-shell.css']:
        shutil.copyfile(BASE / 'static-runtime' / name, snap.output / name)
    print('Pinned build %s; %d files; %.2f GB expected' %
          (build, len(tasks), sum(size or 0 for _, size, _ in tasks) / 1e9), flush=True)
    (snap.output / 'download-plan.json').write_text(json.dumps(tasks), encoding='utf-8')
    snap.write_state(tasks, build)
    with concurrent.futures.ThreadPoolExecutor(max_workers=options.workers) as pool:
        futures = [pool.submit(snap.download, task) for task in tasks]
        while any(not f.done() for f in futures):
            time.sleep(10)
            state = snap.write_state(tasks, build)
            print(json.dumps({k: state[k] for k in ['completed', 'total', 'downloaded_this_run', 'MiB_s', 'elapsed_seconds']}), flush=True)
        for future in futures:
            future.result()
    # Two non-final documentation pages have a long-standing stale byte count.
    # Preserve the source count in each record and use the actual verified size
    # for local reads. No game archive or executable is allowed this exception.
    sizes = {name.removeprefix('/data/'): rec['bytes'] for name, rec in snap.records.items()
             if 'source_manifest_bytes' in rec}
    if sizes:
        for row in manifest['files']:
            if row[0] in sizes:
                row[1] = sizes[row[0]]
        (snap.output / 'data/manifest.json').write_text(json.dumps(manifest, separators=(',', ':')), encoding='utf-8')
        tasks = [(name, snap.records[name]['bytes'] if name in snap.records and
                  'source_manifest_bytes' in snap.records[name] else size, query)
                 for name, size, query in tasks]
        (snap.output / 'download-plan.json').write_text(json.dumps(tasks), encoding='utf-8')
    state = snap.write_state(tasks, build, complete=not options.runtime_only)
    (snap.output / 'file-integrity.json').write_text(json.dumps(list(snap.records.values()), indent=2), encoding='utf-8')
    if not snap.failures:
        install_runtime(snap.output, build)
    print(json.dumps(state, indent=2), flush=True)
    return 1 if snap.failures else 0


if __name__ == '__main__':
    raise SystemExit(main())
