import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

from shader_overrides import SHADERS, install_shader_overrides, shader_source
_spec = importlib.util.spec_from_file_location('recover_ms_shader', Path(__file__).with_name('shader_overrides') / 'recover.py')
_recovery = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_recovery)
embedded_shaders, fnv1a64 = _recovery.embedded_shaders, _recovery.fnv1a64


class ShaderOverrideTests(unittest.TestCase):
    def index(self):
        return {**{key: {'stage': 'cs', 'effect': 'tiled_lightingMS', 'program': record['program'], 'ok': False, 'stage_failed': 'tint', 'error': 'nonuniform barrier'} for key, record in SHADERS.items()}, '_packs': [{'file': 'original.bin'}], 'other': {'ok': True}}

    def test_installer_restores_exact_records_preserves_unrelated_assets_and_is_repeatable(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            (directory / 'index.json').write_text(json.dumps(self.index()))
            written = install_shader_overrides(directory)
            self.assertEqual(len(written), 3)
            first = {p.name: p.read_bytes() for p in written}
            index = json.loads(first['index.json'])
            self.assertEqual(index['_packs'], [{'file': 'original.bin'}])
            self.assertEqual(index['other'], {'ok': True})
            for key in SHADERS:
                self.assertTrue(index[key]['ok'])
                self.assertNotIn('stage_failed', index[key])
                self.assertNotIn('p', index[key])
                self.assertEqual(index[key]['sha256'], hashlib.sha256(first[key + '.wgsl']).hexdigest())
            install_shader_overrides(directory)
            self.assertEqual(first, {p.name: p.read_bytes() for p in written})

    def test_identity_mismatch_fails_before_writing_any_override(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            index = self.index()
            index['14244e342d38c1bc']['program'] = 'different'
            original = json.dumps(index)
            (directory / 'index.json').write_text(original)
            with self.assertRaisesRegex(ValueError, 'identity changed'):
                install_shader_overrides(directory)
            self.assertEqual(list(directory.glob('*.wgsl')), [])
            self.assertEqual((directory / 'index.json').read_text(), original)

    def test_uniformity_fix_preserves_original_workgroup_layout_and_group_barriers(self):
        for key, record in SHADERS.items():
            source = shader_source(key)
            self.assertIn(f"@workgroup_size({record['tile']}u, {record['tile']}u, {record['layers']}u)", source)
            self.assertEqual(source.count('  workgroupBarrier();'), 2)
            self.assertIn('var stride = laneCount >> 1u;', source)
            self.assertNotIn('var<private>', source)
            self.assertNotIn('diagnostic(off', source)
            self.assertNotIn('__', source)

    def test_provenance_matches_rendered_sources_and_normalized_instruction_witnesses(self):
        directory = Path(__file__).with_name('shader_overrides')
        provenance = json.loads((directory / 'provenance.json').read_text())
        for key in SHADERS:
            record = provenance['shaders'][key]
            self.assertEqual(record['renderedWgslSha256'], hashlib.sha256(shader_source(key).encode()).hexdigest())
            assembly = (directory / (key + '.asm')).read_text().encode()
            self.assertEqual(record['disassemblySha256'], hashlib.sha256(assembly).hexdigest())

    @unittest.skipUnless(Path('standalone/data/common/shaders/win32_40/tiled_lightingMS.fxc').exists(), 'Pinned shader carrier not installed')
    def test_original_bytecode_hashes_and_offsets_match_the_requested_shaders(self):
        carrier = Path('standalone/data/common/shaders/win32_40/tiled_lightingMS.fxc').read_bytes()
        self.assertEqual(hashlib.sha256(carrier).hexdigest(), '3875f132fce724c8449cd944524d52d7b0d7f07b2a21d141e567221ad4aa7a9f')
        actual = {fnv1a64(payload): (offset, len(payload), hashlib.sha256(payload).hexdigest()) for offset, payload in embedded_shaders(carrier) if fnv1a64(payload) in SHADERS}
        self.assertEqual(actual, {
            '0930ebb7e92e9acc': (68906, 5144, 'a85cf0e7bb6ca8b884a4d4243466102cdbee83852ebdaef6dcc9e6ebda881899'),
            '14244e342d38c1bc': (74984, 5144, 'f1c52f3a9d74090ed4fc5be788a46c00ee00b4a12bfaa7d8b21a0d8728a75f09'),
        })


if __name__ == '__main__':
    unittest.main()
