import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from prepare_standalone import Snapshot, build_page, adapt_workers


class Response(io.BytesIO):
    def __init__(self, body, status=200, headers=None):
        super().__init__(body)
        self.status = status
        self.headers = headers or {'Content-Length': str(len(body))}


class DownloadTests(unittest.TestCase):
    def test_worker_patches_require_all_known_markers(self):
        with self.assertRaisesRegex(ValueError, 'Pinned runtime changed'):
            adapt_workers('changed upstream worker', '', '')

    def test_runtime_adaptation_preserves_the_pinned_source_workers(self):
        root = Path(__file__).parent / 'standalone'
        if not (root / 'source-lock.json').exists():
            self.skipTest('Pinned runtime not installed')
        build = json.loads((root / 'source-lock.json').read_text())['build']
        source = root / 'b' / build
        names = ['loader.js', 'wgpu_worker.js', 'io_worker.js']
        original = [(source / name).read_bytes() for name in names]
        patched = adapt_workers(*[text.decode() for text in original])
        self.assertIn('standalonePresentation.accept(pendingSkips, pipelinesPending', patched['wgpu_worker.js'])
        self.assertIn("new Worker('/runtime/io_worker.js?iomb='", patched['loader.js'])
        self.assertIn('memoryPolicy.prune()', patched['io_worker.js'])
        self.assertIn('retireEmptyArenas()', patched['wgpu_worker.js'])
        self.assertIn("gq.set('session', m.session", patched['loader.js'])
        self.assertIn("encodeURIComponent(m.session", patched['loader.js'])
        self.assertIn("new BroadcastChannel('game-memory-'", patched['io_worker.js'])
        self.assertIn("memoryChannel.postMessage({fps:", patched['wgpu_worker.js'])
        self.assertEqual(original, [(source / name).read_bytes() for name in names])

    def test_direct_wasm_is_hashed_and_preserved(self):
        with tempfile.TemporaryDirectory() as folder:
            s = Snapshot(Path(folder), 1)
            data = b'\0asm\1\0\0\0'
            with patch.object(s, 'request', return_value=Response(data)):
                s.download(('/b/test/game.wasm', len(data), ''))
            self.assertEqual((Path(folder) / 'b/test/game.wasm').read_bytes(), data)
            self.assertEqual(s.completed, 1)
            self.assertEqual(len(s.records['/b/test/game.wasm']['sha256']), 64)

    def test_resume_appends_only_a_matching_range(self):
        with tempfile.TemporaryDirectory() as folder:
            s = Snapshot(Path(folder), 1)
            (Path(folder) / 'file.download').write_bytes(b'ab')
            response = Response(b'cd', 206, {'Content-Length': '2', 'Content-Range': 'bytes 2-3/4'})
            with patch.object(s, 'request', return_value=response) as request:
                s.download(('/file', 4, '?v=one'))
            self.assertEqual((Path(folder) / 'file').read_bytes(), b'abcd')
            self.assertEqual(request.call_args.args[1], 2)

    def test_core_archive_size_drift_never_passes(self):
        with tempfile.TemporaryDirectory() as folder:
            s = Snapshot(Path(folder), 1)
            with patch.object(s, 'request', side_effect=lambda *a: Response(b'abc')), patch('prepare_standalone.time.sleep'), patch('builtins.print'):
                s.download(('/data/game.rpf', 4, ''))
            self.assertEqual(s.completed, 0)
            self.assertEqual(len(s.failures), 1)
            self.assertFalse((Path(folder) / 'data/game.rpf').exists())

    def test_stale_documentation_size_is_recorded_explicitly(self):
        with tempfile.TemporaryDirectory() as folder:
            s = Snapshot(Path(folder), 1)
            name = '/data/common/non_final/www/parser/schemas.html'
            data = b'<html>source documentation with injected host markup</html>'
            with patch.object(s, 'request', return_value=Response(data)) as request:
                s.download((name, 3, '?v=pinned'))
            self.assertEqual(s.records[name]['source_manifest_bytes'], 3)
            self.assertEqual(s.records[name]['bytes'], len(data))
            self.assertIn('&whole=1', request.call_args.args[0])

    def test_ready_state_is_false_when_any_download_failed(self):
        with tempfile.TemporaryDirectory() as folder:
            s = Snapshot(Path(folder), 1)
            s.failures = [{'path': '/missing', 'error': '404'}]
            self.assertFalse(s.write_state([('/missing', 5, '')], 'build', complete=True)['ready'])

    def test_source_page_keeps_our_service_worker_and_disables_rendezvous(self):
        page = """<head></head><script>
if ('serviceWorker' in navigator) for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
const RV_URL = location.origin + '/rv';
const isMode = (act) => act === 'story' || act === 'sandbox' || act === 'multi';
const raw = "Donate XMR :) test-wallet";
</script><script src="https://static.cloudflareinsights.com/beacon.min.js"></script>"""
        adapted = build_page(page)
        self.assertIn("scriptURL.endsWith('/standalone-sw.js')", adapted)
        self.assertIn("const RV_URL = '';", adapted)
        self.assertNotIn('static.cloudflareinsights.com', adapted)
        self.assertNotIn("|| act === 'multi'", adapted)
        self.assertNotIn('Donate XMR', adapted)
        self.assertNotIn('test-wallet', adapted)
        self.assertIn('/game-controls.js', adapted)
        self.assertIn('/game-shell.js', adapted)


if __name__ == '__main__':
    unittest.main()
