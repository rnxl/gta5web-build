import unittest
from pathlib import Path
from audio_adapter import adapt_page


class AudioAdapterTests(unittest.TestCase):
    def test_routes_worklet_through_controller_before_context_resume(self):
        source = '<script src="/game-performance.js"></script>\n\t\t\tnode.connect(ctx.destination);\n\t\t\tawait ctx.resume();'
        output = adapt_page(source)
        self.assertLess(output.index('/game-audio.js'), output.index('/game-performance.js'))
        self.assertIn('window.StandaloneAudioController.connect(ctx,node);', output)
        self.assertNotIn('node.connect(ctx.destination)', output)
        self.assertLess(output.index('Controller.connect'), output.index('await ctx.resume()'))

    def test_changed_or_duplicate_pinned_hook_fails_closed(self):
        with self.assertRaises(ValueError):
            adapt_page('<script src="/game-performance.js"></script>node.connect(context.destination)')
        with self.assertRaises(ValueError):
            adapt_page('<script src="/game-performance.js"></script>\n' +
                       '\t\t\tnode.connect(ctx.destination);\n' * 2)

    def test_installed_pinned_page_has_exact_audio_hook(self):
        path = Path('standalone/source-page.html')
        if not path.exists():
            self.skipTest('Original pinned page is not installed')
        source = path.read_text(encoding='utf-8')
        self.assertEqual(source.count('\t\t\tnode.connect(ctx.destination);'), 1)
        from prepare_standalone import build_page
        output = adapt_page(build_page(source))
        self.assertIn('<script src="/game-audio.js"></script>', output)
        self.assertNotIn('node.connect(ctx.destination);', output)


if __name__ == '__main__':
    unittest.main()
