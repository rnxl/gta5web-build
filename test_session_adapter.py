import json
import hashlib
import unittest
from pathlib import Path

from prepare_standalone import adapt_workers, build_page
from runtime_adapters import native_workers
from canvas_lifecycle_adapter import adapt_loader, adapt_page
from gpu_health_adapter import adapt_gpu_health
from io_resilience_adapter import adapt_io
from presentation_adapter import adapt_presentation
from ms_depth_shader_adapter import adapt_ms_depth_shaders
from frame_capture_adapter import adapt_frame_capture
from road_spawn_adapter import adapt_road_spawn
from audio_adapter import adapt_page as adapt_audio_page
from pipeline_warmup_adapter import adapt_pipeline_warmup
from session_adapter import scope_engine_channels, scope_page_channels, scope_worker_channels


class SessionAndIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = Path(__file__).parent / 'standalone'
        if not (cls.root / 'source-lock.json').is_file():
            raise unittest.SkipTest('Pinned runtime not installed')
        build = json.loads((cls.root / 'source-lock.json').read_text())['build']
        cls.original = cls.root / 'b' / build

    def test_full_adapter_chain_preserves_private_channels_and_native_bootstrap(self):
        names = ['loader.js', 'wgpu_worker.js', 'io_worker.js']
        workers = adapt_workers(*[(self.original / n).read_text(encoding='utf-8') for n in names])
        workers['loader.js'], glue = native_workers(workers['loader.js'], (self.original / 'game.js').read_text(encoding='utf-8'))
        gpu = scope_worker_channels(adapt_frame_capture(adapt_ms_depth_shaders(adapt_presentation(adapt_pipeline_warmup(adapt_gpu_health(workers['wgpu_worker.js']))))))
        io = scope_worker_channels(adapt_io(workers['io_worker.js']))
        loader, glue = scope_engine_channels(adapt_loader(workers['loader.js']), glue)
        for worker in [gpu, io]:
            self.assertNotRegex(worker, r"new BroadcastChannel\('game-(progress|io|fps|log|debug)'\)")
        self.assertIn('standaloneSession:m.session', loader)
        self.assertIn('globalThis.__standaloneSession=m.session', loader)
        self.assertIn('StandaloneNativeWorker.initialize', loader)
        self.assertIn('StandaloneNativeWorker.wrap', glue)
        self.assertIn('pagePort=e.data.wasmPagePort;globalThis.__standaloneSession=e.data.standaloneSession', glue)
        self.assertNotIn('const c=new BroadcastChannel(name);', glue)
        self.assertIn('await standaloneFramePresenter.present', gpu)
        self.assertNotIn('standalonePresentation.accept(', gpu)
        self.assertIn('StandaloneIO.exactRange', io)

    def test_page_unload_cannot_close_another_session_io_worker(self):
        page = scope_page_channels(adapt_audio_page(adapt_page(build_page((self.root / 'source-page.html').read_text(encoding='utf-8')))))
        self.assertIn("new BroadcastChannel('game-io'+'-'+window.StandaloneSession).postMessage('close')", page)
        self.assertIn("new BroadcastChannel(name+'-'+window.StandaloneSession).onmessage", page)
        self.assertNotRegex(page, r"new BroadcastChannel\('game-(progress|io|fps|log|debug)'\)")
        self.assertIn('StandaloneCanvasLifecycle.engine(d)', page)
        self.assertIn('StandaloneMemoryMonitor.message(d)', page)
        self.assertNotIn('SIGILL it ran out of memory', page)

    def test_prepared_package_contains_the_current_generated_workers_and_helpers(self):
        report_path = self.root / 'runtime/native-bindings.json'
        if not report_path.is_file():
            self.skipTest('Adapted package not prepared')
        report = json.loads(report_path.read_text())
        names = ['loader.js', 'wgpu_worker.js', 'io_worker.js']
        workers = adapt_workers(*[(self.original / n).read_text(encoding='utf-8') for n in names])
        workers['loader.js'], workers['game.js'] = native_workers(workers['loader.js'], (self.original / 'game.js').read_text(encoding='utf-8'), '/runtime/'+report['module_file'])
        workers['wgpu_worker.js'] = scope_worker_channels(adapt_frame_capture(adapt_ms_depth_shaders(adapt_presentation(adapt_pipeline_warmup(adapt_gpu_health(workers['wgpu_worker.js']))))))
        workers['io_worker.js'] = scope_worker_channels(adapt_io(workers['io_worker.js']))
        workers['loader.js'], workers['game.js'] = scope_engine_channels(adapt_loader(workers['loader.js']), workers['game.js'])
        page = scope_page_channels(adapt_audio_page(adapt_page(build_page((self.root / 'source-page.html').read_text(encoding='utf-8')))))
        outputs = {self.root/'runtime'/n:text for n,text in workers.items()}
        outputs[self.root/'play.html'] = page
        for source in (Path(__file__).parent/'static-runtime').iterdir():
            if source.is_file():
                value=source.read_text(encoding='utf-8')
                outputs[self.root/source.name] = adapt_road_spawn(value) if source.name=='native-worker.js' else value
        for file, expected in outputs.items():
            actual = file.read_text(encoding='utf-8')
            self.assertEqual(hashlib.sha256(actual.encode()).hexdigest(), hashlib.sha256(expected.encode()).hexdigest(), 'Stale prepared runtime: '+str(file))


if __name__ == '__main__':
    unittest.main()
