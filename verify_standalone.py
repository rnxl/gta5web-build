"""Verify the local standalone download without contacting the upstream site."""
import argparse
import hashlib
import json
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
    return {'build': lock['build'], 'files': len(plan), 'sha256_checked': hashes,
            'missing': missing, 'changed': changed, 'unrecorded': unrecorded,
            'wasm_signature': valid,
            'ready': not missing and not changed and not unrecorded and valid,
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
