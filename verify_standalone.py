"""Verify the local standalone download without contacting the upstream site."""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path


def verify(root, hashes=True):
    root = root.resolve()
    plan = json.loads((root / 'download-plan.json').read_text(encoding='utf-8'))
    records = {r['path']: r for r in json.loads((root / 'file-integrity.json').read_text(encoding='utf-8'))}
    missing, changed, unrecorded = [], [], []
    for name, expected_size, query in plan:
        file = root / name.lstrip('/')
        record = records.get(name)
        if not file.is_file():
            missing.append(name)
            continue
        if record is None or record.get('query', '') != query:
            unrecorded.append(name)
            continue
        if file.stat().st_size != record['bytes'] or expected_size is not None and record['bytes'] != expected_size:
            changed.append(name)
            continue
        if hashes:
            with file.open('rb') as source:
                if hashlib.file_digest(source, 'sha256').hexdigest() != record['sha256']:
                    changed.append(name)
    for name in ['index.html', 'play.html', 'standalone-sw.js', 'data/manifest.json', 'source-lock.json']:
        if not (root / name).is_file():
            missing.append(name)
    lock = json.loads((root / 'source-lock.json').read_text(encoding='utf-8'))
    wasm = root / 'b' / lock['build'] / 'game.wasm'
    valid = False
    if wasm.is_file():
        with wasm.open('rb') as source:
            valid = source.read(8) == b'\0asm\1\0\0\0'
    native = None
    shaders = None
    if (root / 'runtime').exists():
        required = ['runtime/loader.js', 'runtime/game.js', 'runtime/wgpu_worker.js', 'runtime/io_worker.js',
                    'runtime/native-bindings.json', 'native-worker.js', 'native-client.js',
                    'game-memory.js', 'memory-monitor.js', 'script-globals.js', 'story-properties.js', 'models.json',
                    'game-controls.js', 'game-performance.js', 'game-shell.js', 'game-shell.css', 'game-menu.js',
                    'game-presentation.js', 'gpu-health.js', 'io-resilience.js', 'canvas-lifecycle.js',
                    'gpu-frame-capture.js', 'frame-capture-page.js', 'driving-test.js', 'screen-awake.js', 'runtime/shader-overrides.json']
        for name in required:
            if not (root / name).is_file(): missing.append(name)
        native = {'valid': False, 'sha256_checked': hashes}
        try:
            report = json.loads((root / 'runtime/native-bindings.json').read_text(encoding='utf-8'))
            filename = report['module_file']
            if not re.fullmatch(r'game-[0-9a-f]{64}\.wasm', filename):
                raise ValueError('Invalid generated WASM filename')
            file = root / 'runtime' / filename
            if not file.is_file():
                missing.append('runtime/' + filename)
            else:
                with file.open('rb') as source:
                    signature = source.read(8) == b'\0asm\1\0\0\0'
                    source.seek(0)
                    actual = hashlib.file_digest(source, 'sha256').hexdigest() if hashes else report['output_sha256']
                original_record = records.get('/b/' + lock['build'] + '/game.wasm', {})
                native['valid'] = (signature and file.stat().st_size == report['output_bytes'] and
                                   actual == report['output_sha256'] and filename == 'game-' + report['output_sha256'] + '.wasm' and
                                   report['source_sha256'] == original_record.get('sha256') and
                                   '/runtime/' + filename in (root / 'runtime/loader.js').read_text(encoding='utf-8'))
                native['module_file'] = filename
                if not native['valid']: changed.append('runtime/' + filename)
        except (OSError, ValueError, KeyError, TypeError) as error:
            native['error'] = str(error)
        shaders = {'valid':False,'sha256_checked':hashes}
        try:
            report=json.loads((root/'runtime/shader-overrides.json').read_text(encoding='utf-8'))
            expected={'runtime/shaders/index.json','runtime/shaders/0930ebb7e92e9acc.wgsl','runtime/shaders/14244e342d38c1bc.wgsl'}
            if {r['path'] for r in report['files']}!=expected or len(report['files'])!=3:
                raise ValueError('Unexpected derived shader paths')
            original_index=root/'b'/lock['build']/'shaders/index.json'
            if hashlib.sha256(original_index.read_bytes()).hexdigest()!=report['source_index_sha256']:
                raise ValueError('Pinned shader index changed')
            shaders['valid']=True
            for record in report['files']:
                file=root/record['path']
                if not file.is_file():missing.append(record['path']);shaders['valid']=False
                elif file.stat().st_size!=record['bytes'] or hashes and hashlib.sha256(file.read_bytes()).hexdigest()!=record['sha256']:
                    changed.append(record['path']);shaders['valid']=False
        except (OSError, ValueError, KeyError, TypeError) as error:
            shaders['error']=str(error)
    return {'build': lock['build'], 'files': len(plan), 'sha256_checked': hashes,
            'missing': missing, 'changed': changed, 'unrecorded': unrecorded,
            'wasm_signature': valid,
            'native_adapter': native,
            'shader_overrides': shaders,
            'ready': not missing and not changed and not unrecorded and valid and (native is None or native['valid']) and (shaders is None or shaders['valid']),
            'browser_gameplay': 'Separate browser verification required.'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parent / 'standalone')
    parser.add_argument('--sizes-only', action='store_true')
    args = parser.parse_args()
    report = verify(args.root, not args.sizes_only)
    (args.root / 'verification.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps(report, indent=2))
    sys.exit(0 if report['ready'] else 1)
