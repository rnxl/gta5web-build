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

    def native_fixture(self):
        runtime=self.root/'runtime';runtime.mkdir()
        content=b'\0asm\1\0\0\0\0\x02\x01x'
        digest=hashlib.sha256(content).hexdigest();filename='game-'+digest+'.wasm'
        (runtime/filename).write_bytes(content)
        report={'module_file':filename,'output_sha256':digest,'output_bytes':len(content),
                'source_sha256':hashlib.sha256(b'\0asm\1\0\0\0').hexdigest()}
        (runtime/'native-bindings.json').write_text(json.dumps(report))
        for name in ['loader.js','game.js','wgpu_worker.js','io_worker.js']:
            (runtime/name).write_text('/runtime/'+filename)
        for name in ['native-worker.js','native-client.js','game-memory.js','memory-monitor.js','script-globals.js','story-properties.js','models.json',
                     'game-controls.js','game-performance.js','game-shell.js','game-shell.css','game-menu.js',
                     'game-presentation.js','gpu-health.js','io-resilience.js','canvas-lifecycle.js',
                     'gpu-frame-capture.js','frame-capture-page.js','driving-test.js','screen-awake.js']:
            (self.root/name).write_text('fixture')
        original_index=self.root/'b/fixture/shaders/index.json';original_index.parent.mkdir();original_index.write_text('fixture')
        derived=runtime/'shaders';derived.mkdir()
        shader_records=[]
        for name in ['index.json','0930ebb7e92e9acc.wgsl','14244e342d38c1bc.wgsl']:
            file=derived/name;file.write_text('fixture')
            shader_records.append({'path':file.relative_to(self.root).as_posix(),'bytes':len(b'fixture'),'sha256':hashlib.sha256(b'fixture').hexdigest()})
        (runtime/'shader-overrides.json').write_text(json.dumps({'source_index_sha256':hashlib.sha256(b'fixture').hexdigest(),'files':shader_records}))
        return runtime/filename

    def test_native_adapter_hash_source_and_loader_mapping_are_verified(self):
        file=self.native_fixture()
        self.assertTrue(verify(self.root)['native_adapter']['valid'])
        content=file.read_bytes();file.write_bytes(content[:-1]+b'y')
        self.assertTrue(verify(self.root,hashes=False)['ready'])
        self.assertFalse(verify(self.root)['ready'])

    def test_incomplete_or_escaping_native_adapters_never_pass(self):
        self.native_fixture()
        (self.root/'native-worker.js').unlink()
        self.assertFalse(verify(self.root)['ready'])
        report=self.root/'runtime/native-bindings.json'
        data=json.loads(report.read_text());data['module_file']='../../outside.wasm';report.write_text(json.dumps(data))
        self.assertFalse(verify(self.root)['native_adapter']['valid'])

    def test_derived_shader_corruption_and_missing_sources_fail_verification(self):
        self.native_fixture();self.assertTrue(verify(self.root)['shader_overrides']['valid'])
        (self.root/'runtime/shaders/0930ebb7e92e9acc.wgsl').write_text('changed')
        self.assertFalse(verify(self.root)['ready'])
        (self.root/'runtime/shaders/14244e342d38c1bc.wgsl').unlink()
        self.assertIn('runtime/shaders/14244e342d38c1bc.wgsl',verify(self.root)['missing'])


if __name__ == '__main__':
    unittest.main()
