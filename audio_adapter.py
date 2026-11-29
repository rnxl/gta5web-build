"""Connect the pinned AudioWorklet through a persistent, initially silent gain."""
from runtime_adapters import once


def adapt_page(page):
    page = once(page, '<script src="/game-performance.js"></script>',
                '<script src="/game-audio.js"></script>\n<script src="/game-performance.js"></script>')
    return once(page, '\t\t\tnode.connect(ctx.destination);',
                '\t\t\twindow.StandaloneAudioController.connect(ctx,node);')
