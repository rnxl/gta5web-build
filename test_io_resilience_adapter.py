import subprocess
import tempfile
import unittest
from pathlib import Path
from prepare_standalone import adapt_workers
from io_resilience_adapter import adapt_io
from canvas_lifecycle_adapter import adapt_page, adapt_loader
from prepare_standalone import build_page

ROOT=Path(__file__).parent
SOURCE=ROOT/'standalone/b/d045dd0637'

class ResilienceAdapters(unittest.TestCase):
    def test_adapted_worker_rebinds_after_await_and_wakes_failed_engine_read(self):
        if not SOURCE.exists():self.skipTest('Pinned package not installed')
        workers=adapt_workers(*[(SOURCE/name).read_text(encoding='utf-8') for name in ['loader.js','wgpu_worker.js','io_worker.js']])
        source=adapt_io(workers['io_worker.js'])
        self.assertNotIn('mem.grow(0)',source)
        self.assertIn('blockScheduler.promote(key)',source)
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'io.js';path.write_text(source,encoding='utf-8')
            subprocess.run(['node','--check',str(path)],check=True,capture_output=True)
            result=subprocess.run(['node',str(ROOT/'verify_generated_io.cjs'),str(path)],capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)

    def test_canvas_adaptation_keeps_transfer_and_css_only_sizes(self):
        if not SOURCE.exists():self.skipTest('Pinned package not installed')
        page=adapt_page(build_page((ROOT/'standalone/source-page.html').read_text(encoding='utf-8')))
        self.assertIn('StandaloneCanvasLifecycle.renderSize',page)
        self.assertIn('StandaloneCanvasLifecycle.fit(canvas',page)
        self.assertIn('worker.onmessageerror',page)
        self.assertIn("diagnostics: q.get('diagnostics')==='1'",page)
        self.assertNotIn("staleBuildCheck('loader.js'); };",page)
        self.assertNotIn('gpuLostReloadAt',page)
        self.assertNotIn('setTimeout(() => location.reload()',page)
        loader=adapt_loader((SOURCE/'loader.js').read_text(encoding='utf-8'))
        self.assertIn("gq.set('diagnostics','1')",loader)
        self.assertIn('io.onerror=',loader)
        self.assertIn('io.onmessageerror=',loader)
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'loader.js';path.write_text(loader,encoding='utf-8');subprocess.run(['node','--check',str(path)],check=True,capture_output=True)
            result=subprocess.run(['node',str(ROOT/'verify_generated_loader.cjs'),str(path)],capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)

if __name__=='__main__':unittest.main()
