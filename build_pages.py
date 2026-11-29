"""Package a verified standalone build as same-origin Cloudflare Pages files."""
import argparse
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import shutil
import subprocess
import sys
from urllib.parse import quote

BASE = Path(__file__).resolve().parent
CHUNK_BYTES = 2 * 1048576
LEGACY_CHUNK_BYTES = 20 * 1048576
MAX_ASSETS = 20000


def digest(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def copy_file(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    # Hard links keep large local builds from duplicating unchanged assets.
    try:
        os.link(source, target)
    except OSError:
        shutil.copyfile(source, target)


def write_chunk(data, root):
    sha = hashlib.sha256(data).hexdigest()
    target = root / (sha + '.bin')
    if not target.exists():
        target.write_bytes(data)
    return sha


def content_type(name):
    if name.endswith('.wasm'):
        return 'application/wasm'
    return mimetypes.guess_type(name)[0] or 'application/octet-stream'


def prefix_for(source, output, size, chunk_bytes):
    # Archive mounting reads many tiny headers. Pages cannot serve ranges, so
    # publish a small prefix rather than downloading 20 MiB for each header.
    if size <= 1048576 or chunk_bytes < 65536:
        return None
    with source.open('rb') as handle:
        prefix = handle.read(65536)
    if len(prefix) != 65536:
        raise ValueError('Truncated source while packaging archive header')
    sha = hashlib.sha256(prefix).hexdigest()
    target = output / '_game/heads' / (sha + '.bin')
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        target.write_bytes(prefix)
    return {'bytes': len(prefix), 'sha256': sha}


def adapt_service_worker(source):
    markers = {'fetcher:fetch,': 'fetcher:standalonePagesFetch,',
               'fetch(e.request).then(isolated)': 'standalonePagesFetch(e.request).then(isolated)'}
    for old, new in markers.items():
        if source.count(old) != 1:
            raise ValueError('Pinned service-worker marker changed: ' + old)
        source = source.replace(old, new)
    return "importScripts('/pages-files.js');\nconst standalonePagesFetch=StandalonePagesFiles.create({fetcher:fetch.bind(self),origin:self.location.origin});\n" + source


def package(source, output, chunk_bytes=CHUNK_BYTES):
    source, output = source.resolve(), output.resolve()
    if source == output or source in output.parents or output in source.parents:
        raise ValueError('Input and output folders must be separate')
    if output.exists() and any(output.iterdir()):
        raise ValueError('Pages output must be empty; choose a new directory')
    state = json.loads((source / 'package-state.json').read_text())
    if not state.get('ready'):
        raise ValueError('A complete standalone package is required')
    if not 1 <= chunk_bytes <= 25 * 1048576:
        raise ValueError('Chunk size must fit the Pages 25 MiB limit')
    records = json.loads((source / 'file-integrity.json').read_text())
    pinned_path = BASE / 'deployment/pinned/file-integrity.json'
    pinned = {r['path']: r for r in json.loads(pinned_path.read_text())} if pinned_path.exists() else {}
    paths = set()
    expected = {}
    for record in records:
        name = record['path'].lstrip('/')
        if Path(name).is_absolute() or '..' in Path(name).parts or '\\' in name or ':' in name:
            raise ValueError('Unsafe source path: ' + name)
        reference = pinned.get(record['path'])
        if reference and (record['bytes'], record['sha256']) != (reference['bytes'], reference['sha256']):
            raise ValueError('Pinned source changed: ' + name)
        expected[name] = record
        paths.add(name)
    if pinned and set(pinned) != {record['path'] for record in records}:
        raise ValueError('Pinned source inventory changed')
    paths.add('b/' + state['build'] + '/shaders/index.json')
    paths.add('data/manifest.json')
    paths.update(p.name for p in (BASE / 'static-runtime').iterdir() if p.is_file())
    paths.update(['play.html', 'models.json', 'package-state.json', 'runtime/native-bindings.json',
                  'runtime/shader-overrides.json', 'runtime/loader.js', 'runtime/game.js',
                  'runtime/io_worker.js', 'runtime/wgpu_worker.js'])
    native = json.loads((source / 'runtime/native-bindings.json').read_text())
    paths.add('runtime/' + native['module_file'])
    paths.update(p.relative_to(source).as_posix() for p in (source / 'runtime/shaders').rglob('*') if p.is_file())
    paths.difference_update(['_headers', 'standalone-sw.js', 'static-server.cjs', 'Start-Static.cmd', 'README.txt', 'screen-test.html'])
    output.mkdir(parents=True, exist_ok=True)
    chunk_root = output / '_game/chunks'
    chunk_root.mkdir(parents=True)
    manifest = {'schema': 1, 'build': state['build'], 'files': {}}
    total_bytes = 0
    for number, name in enumerate(sorted(paths), 1):
        path = source / name
        size = path.stat().st_size
        total_bytes += size
        if size <= chunk_bytes:
            sha = digest(path)
            copy_file(path, output / name)
            # Pages ignores Range for small files too. Index data files so the
            # worker can return validated partial responses from bounded files.
            if name.startswith('data/') and size:
                manifest['files']['/' + quote(name, safe='/')] = {'size': size, 'chunkBytes': chunk_bytes,
                    'sha256': sha, 'type': content_type(name), 'chunks': [sha], 'direct': True}
        else:
            chunks, whole, legacy = [], hashlib.sha256(), bytearray()
            with path.open('rb') as handle:
                while data := handle.read(chunk_bytes):
                    whole.update(data)
                    chunks.append(write_chunk(data, chunk_root))
                    # Preserve the published 20 MiB URLs for open clients that
                    # still hold the preceding manifest during this migration.
                    if chunk_bytes < LEGACY_CHUNK_BYTES and size > LEGACY_CHUNK_BYTES:
                        legacy.extend(data)
                        while len(legacy) >= LEGACY_CHUNK_BYTES:
                            write_chunk(legacy[:LEGACY_CHUNK_BYTES], chunk_root)
                            del legacy[:LEGACY_CHUNK_BYTES]
            if legacy:
                write_chunk(legacy, chunk_root)
            if chunk_bytes < LEGACY_CHUNK_BYTES and size <= LEGACY_CHUNK_BYTES:
                copy_file(path, output / name)
            sha = whole.hexdigest()
            manifest['files']['/' + quote(name, safe='/')] = {'size': size, 'chunkBytes': chunk_bytes,
                'sha256': sha, 'type': content_type(name), 'chunks': chunks}
        reference = expected.get(name)
        if reference and (size != reference['bytes'] or sha != reference['sha256']):
            raise ValueError('Source integrity check failed: ' + name)
        if name == 'runtime/' + native['module_file'] and sha != native['output_sha256']:
            raise ValueError('Derived WASM integrity check failed')
        if name.startswith('data/'):
            prefix = prefix_for(path, output, size, chunk_bytes)
            if prefix:
                manifest['files']['/' + quote(name, safe='/')]['head'] = prefix
        if number % 1000 == 0:
            print('Pages packaging: %d/%d input files' % (number, len(paths)), flush=True)
    (output / 'pages-files.json').write_text(json.dumps(manifest, separators=(',', ':')))
    shutil.copyfile(BASE / 'deployment/pages-files.js', output / 'pages-files.js')
    worker = adapt_service_worker((source / 'standalone-sw.js').read_text(encoding='utf-8'))
    (output / 'standalone-sw.js').write_text(worker, encoding='utf-8')
    # The deployed site starts muted even on a first visit. Local preferences stay unchanged.
    index = output / 'index.html'
    text = index.read_text(encoding='utf-8')
    marker = 'const q=new URLSearchParams(location.search);'
    if text.count(marker) != 1:
        raise ValueError('Launcher marker changed')
    # Break the hard link before changing a deployed launcher.
    index.unlink()
    index.write_text(text.replace(marker, marker+"\n  if(!q.has('muted'))q.set('muted','1');"), encoding='utf-8')
    headers = (source / '_headers').read_text(encoding='utf-8')
    headers += '\n/_game/chunks/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/_game/heads/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/standalone-sw.js\n  Cache-Control: no-cache\n\n/pages-files.json\n  Cache-Control: no-cache\n'
    (output / '_headers').write_text(headers, encoding='utf-8')
    # A real 404 prevents the Pages SPA fallback from returning HTML as game data.
    (output / '404.html').write_text('<!doctype html><title>File unavailable</title><h1>File unavailable</h1>')
    assets = [p for p in output.rglob('*') if p.is_file()]
    if len(assets) > MAX_ASSETS or any(p.stat().st_size > 25 * 1048576 for p in assets):
        raise ValueError('Pages output exceeds its file-count or file-size limit')
    result = {'build': state['build'], 'inputFiles': len(paths), 'outputFiles': len(assets),
        'primaryChunkBytes': chunk_bytes, 'compatibilityChunkBytes': LEGACY_CHUNK_BYTES,
        'inputBytes': total_bytes, 'chunkedFiles': sum(not file.get('direct') for file in manifest['files'].values()),
        'rangeFiles': len(manifest['files']),
        'headerFiles': sum('head' in file for file in manifest['files'].values()),
        'outputBytes': sum(p.stat().st_size for p in assets), 'largestFileBytes': max(p.stat().st_size for p in assets),
        'defaultMuted': True, 'foreignAssetOrigin': None}
    print(json.dumps(result, indent=2), flush=True)
    return result


def prepare(source, workers):
    if not (source / 'source-lock.json').exists():
        for relative in ['source-lock.json', 'source-page.html', 'data/manifest.json']:
            target = source / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(BASE / 'deployment/pinned' / relative, target)
    subprocess.run([sys.executable, str(BASE / 'prepare_standalone.py'), '--output', str(source), '--workers', str(workers)], check=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', type=Path, default=BASE / 'standalone')
    parser.add_argument('--output', type=Path, default=BASE / 'pages-dist')
    parser.add_argument('--prepare', action='store_true')
    parser.add_argument('--workers', type=int, default=64)
    options = parser.parse_args()
    if options.prepare:
        prepare(options.input, options.workers)
    package(options.input, options.output)
