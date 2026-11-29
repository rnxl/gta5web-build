import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from verify_standalone import verify


class IntegrityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        files = {'/b/fixture/game.wasm': b'\0asm\1\0\0\0', '/data/asset.bin': b'content'}
        records = []
        for name, content in files.items():
            file = self.root / name.lstrip('/')
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(content)
            records.append({'path': name, 'bytes': len(content), 'sha256': hashlib.sha256(content).hexdigest(), 'query': ''})
        for name in ['index.html', 'play.html', 'standalone-sw.js', 'data/manifest.json']:
            (self.root / name).write_text('fixture')
        (self.root / 'source-lock.json').write_text(json.dumps({'build': 'fixture'}))
        (self.root / 'download-plan.json').write_text(json.dumps([[n, len(c), ''] for n, c in files.items()]))
        (self.root / 'file-integrity.json').write_text(json.dumps(records))

    def test_complete_fixture_passes_without_network(self):
        self.assertTrue(verify(self.root)['ready'])

    def test_same_size_corruption_is_detected_by_hash(self):
        (self.root / 'data/asset.bin').write_bytes(b'changed')
        self.assertTrue(verify(self.root, hashes=False)['ready'])
        result = verify(self.root)
        self.assertFalse(result['ready'])
        self.assertEqual(result['changed'], ['/data/asset.bin'])

    def test_missing_file_is_reported(self):
        (self.root / 'data/asset.bin').unlink()
        result = verify(self.root)
        self.assertFalse(result['ready'])
        self.assertEqual(result['missing'], ['/data/asset.bin'])

    def test_file_without_a_download_record_is_not_verified(self):
        (self.root / 'file-integrity.json').write_text('[]')
        result = verify(self.root)
        self.assertFalse(result['ready'])
        self.assertEqual(len(result['unrecorded']), 2)


if __name__ == '__main__':
    unittest.main()
