import unittest

from frame_capture_adapter import adapt_frame_capture


class FrameCaptureAdapterTests(unittest.TestCase):
    def fixture(self):
        return ('const RING_DATA = 64;\n'
                'const options={notify:standalonePresentationNotify,strictSkippedDraws:false};')

    def test_opt_in_import_and_guarded_callback(self):
        gpu = adapt_frame_capture(self.fixture())
        self.assertIn("get('diagnostics')==='1'", gpu)
        self.assertIn("importScripts('/gpu-frame-capture.js')", gpu)
        self.assertIn("new BroadcastChannel('game-capture-'", gpu)
        self.assertIn('onCommit:standaloneCaptureCommitted,notify:', gpu)
        self.assertIn('try{standaloneFrameCapture?.committed(sample)}catch{}', gpu)
        self.assertEqual(gpu.count('const RING_DATA = 64;'), 1)

    def test_changed_or_duplicate_pinned_markers_fail_closed(self):
        for gpu in [self.fixture().replace('const RING_DATA = 64;', ''),
                    self.fixture() + '\nconst RING_DATA = 64;',
                    self.fixture().replace('notify:standalonePresentationNotify,strictSkippedDraws:', 'notify:changed,strictSkippedDraws:')]:
            with self.subTest(gpu=gpu), self.assertRaises(ValueError):
                adapt_frame_capture(gpu)


if __name__ == '__main__':
    unittest.main()
