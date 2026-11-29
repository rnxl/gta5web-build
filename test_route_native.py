"""Pinned artifact inspection checks, not native engine/task execution."""
from pathlib import Path
import unittest
from wasm_native_bridge import Module, SYMBOLS, VERIFIED_NATIVE_ABIS, verify_native_binding


class RouteNativeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = Path('standalone/b/d045dd0637/game.wasm')
        if not source.exists():
            raise unittest.SkipTest('Pinned engine is not installed')
        cls.module = Module(source.read_bytes())

    def test_actual_original_names_types_and_body_hashes_match_each_diagnostic_native(self):
        for public, index in [('trainer_vehicle_ped_is_in', 60786), ('trainer_set_heading', 53679),
                              ('trainer_drive_long_range', 64210), ('trainer_clear_ped_tasks', 64295)]:
            with self.subTest(public=public):
                entry, = self.module.find(SYMBOLS[public])
                self.assertEqual(entry['index'], index)
                result = verify_native_binding(self.module, public, entry)
                self.assertEqual(result['body_sha256'], VERIFIED_NATIVE_ABIS[public]['body_sha256'])
        drive = VERIFIED_NATIVE_ABIS['trainer_drive_long_range']
        self.assertEqual(drive['signature'], {'args': [127,127,126,125,127,125], 'results': []})
        self.assertEqual(drive['abi']['input_vector_float_offsets'], [0,8,16])

    def test_diagnostic_bindings_fail_closed_on_signature_or_body_drift(self):
        for public in ['trainer_vehicle_ped_is_in', 'trainer_set_heading', 'trainer_drive_long_range', 'trainer_clear_ped_tasks']:
            entry, = self.module.find(SYMBOLS[public])
            with self.assertRaisesRegex(ValueError, 'ABI changed'):
                verify_native_binding(self.module, public, {**entry, 'signature': {'args': [], 'results': []}})
            class Changed:
                def body(self, index):
                    return b'changed'
            with self.assertRaisesRegex(ValueError, 'body changed'):
                verify_native_binding(Changed(), public, entry)


if __name__ == '__main__':
    unittest.main()
