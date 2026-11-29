import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import build_pages


class PagesPackagingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.source, self.output = self.base / 'standalone', self.base / 'dist'
        self.source.mkdir()
        self.write('package-state.json', json.dumps({'ready': True, 'build': 'test'}))
        self.write('data/manifest.json', '{}')
        self.write('b/test/shaders/index.json', '{}')
        self.write('index.html', "const q=new URLSearchParams(location.search);")
        self.write('_headers', '/*\n  Cross-Origin-Opener-Policy: same-origin\n')
        self.write('standalone-sw.js', 'fetcher:fetch,\nfetch(e.request).then(isolated)')
        for name in ['play.html', 'models.json', 'runtime/shader-overrides.json', 'runtime/loader.js', 'runtime/game.js', 'runtime/io_worker.js', 'runtime/wgpu_worker.js']:
            self.write(name, 'small')
        self.write('runtime/game.wasm', 'abcdefghijklmnop')
        self.write('runtime/native-bindings.json', json.dumps({'module_file': 'game.wasm', 'output_sha256': hashlib.sha256(b'abcdefghijklmnop').hexdigest()}))
        self.write('data/big.rpf', '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ' * 10)
        self.write('data/small.rpf', 'small archive')
        self.write('file-integrity.json', json.dumps([
            {'path': '/data/big.rpf', 'bytes': 360, 'sha256': hashlib.sha256(b'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ' * 10).hexdigest()},
            {'path': '/data/small.rpf', 'bytes': 13, 'sha256': hashlib.sha256(b'small archive').hexdigest()}]))
        self.write('saves/do-not-publish', 'private')
        self.write('traversal-probe.js', 'private')
        (self.base / 'static-runtime').mkdir()
        for name in ['index.html', '_headers', 'standalone-sw.js']:
            (self.base / 'static-runtime' / name).write_text((self.source / name).read_text())
        (self.base / 'deployment').mkdir()
        (self.base / 'deployment/pages-files.js').write_text('transport')
        (self.source / 'runtime/shaders').mkdir()

    def write(self, name, text):
        path = self.source / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def test_large_assets_reconstruct_without_publishing_local_data_or_mutating_inputs(self):
        original = (self.source / 'index.html').read_bytes()
        with patch.object(build_pages, 'BASE', self.base):
            result = build_pages.package(self.source, self.output, chunk_bytes=64)
        manifest = json.loads((self.output / 'pages-files.json').read_text())
        entry = manifest['files']['/data/big.rpf']
        restored = b''.join((self.output / '_game/chunks' / (sha + '.bin')).read_bytes() for sha in entry['chunks'])
        self.assertEqual(restored, b'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ' * 10)
        self.assertEqual((self.output / 'data/big.rpf').read_bytes(), restored)
        self.assertEqual((self.source / 'index.html').read_bytes(), original)
        self.assertIn("q.set('muted','1')", (self.output / 'index.html').read_text())
        self.assertFalse((self.output / 'saves').exists())
        self.assertFalse((self.output / 'traversal-probe.js').exists())
        self.assertTrue(result['defaultMuted'])
        self.assertTrue(manifest['files']['/data/small.rpf']['direct'])
        self.assertEqual(manifest['files']['/data/small.rpf']['sha256'], hashlib.sha256(b'small archive').hexdigest())

    def test_existing_nonempty_output_is_preserved_and_rejected(self):
        self.output.mkdir()
        (self.output / 'keep').write_text('keep')
        with self.assertRaisesRegex(ValueError, 'must be empty'):
            build_pages.package(self.source, self.output)
        self.assertEqual((self.output / 'keep').read_text(), 'keep')

    def test_large_data_archive_has_an_exact_small_header_sidecar(self):
        archive = self.source / 'data/header.rpf'
        original = bytes(range(256)) * 4097
        archive.write_bytes(original)
        records = json.loads((self.source / 'file-integrity.json').read_text())
        records.append({'path': '/data/header.rpf', 'bytes': len(original), 'sha256': hashlib.sha256(original).hexdigest()})
        self.write('file-integrity.json', json.dumps(records))
        with patch.object(build_pages, 'BASE', self.base):
            build_pages.package(self.source, self.output, chunk_bytes=65536)
        record = json.loads((self.output / 'pages-files.json').read_text())['files']['/data/header.rpf']
        prefix = (self.output / '_game/heads' / (record['head']['sha256'] + '.bin')).read_bytes()
        self.assertEqual(prefix, original[:65536])
        self.assertEqual(record['head']['bytes'], 65536)
        self.assertEqual(archive.read_bytes(), original)

    def test_previous_chunk_urls_remain_available_to_already_open_clients(self):
        original = bytes(range(251)) * 40
        self.write('data/legacy.rpf', '')
        (self.source / 'data/legacy.rpf').write_bytes(original)
        records = json.loads((self.source / 'file-integrity.json').read_text())
        records.append({'path': '/data/legacy.rpf', 'bytes': len(original), 'sha256': hashlib.sha256(original).hexdigest()})
        self.write('file-integrity.json', json.dumps(records))
        with patch.object(build_pages, 'BASE', self.base), patch.object(build_pages, 'LEGACY_CHUNK_BYTES', 1024):
            build_pages.package(self.source, self.output, chunk_bytes=256)
        for start in range(0, len(original), 1024):
            piece = original[start:start+1024]
            sha = hashlib.sha256(piece).hexdigest()
            self.assertEqual((self.output / '_game/chunks' / (sha + '.bin')).read_bytes(), piece)

    def test_service_worker_adaptation_requires_both_verified_transport_markers(self):
        with self.assertRaisesRegex(ValueError, 'marker changed'):
            build_pages.adapt_service_worker('unknown worker')

    def test_incomplete_packages_are_not_published(self):
        self.write('package-state.json', '{"ready":false}')
        with self.assertRaisesRegex(ValueError, 'complete standalone'):
            build_pages.package(self.source, self.output)


if __name__ == '__main__':
    unittest.main()
