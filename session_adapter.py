"""Keep upstream progress, shutdown and diagnostic channels private to one game."""
import re
from runtime_adapters import once


CHANNELS = r'game-(?:progress|io|fps|log|debug)'


def scope_worker_channels(worker):
    return re.sub(r"new BroadcastChannel\(('" + CHANNELS + r"')\)",
                  r"new BroadcastChannel(\1+'-'+new URLSearchParams(self.location.search).get('session'))", worker)


def scope_page_channels(page):
    page = once(page, 'new BroadcastChannel(name).onmessage = handler;',
                "new BroadcastChannel(name+'-'+window.StandaloneSession).onmessage = handler;")
    return re.sub(r"new BroadcastChannel\(('" + CHANNELS + r"')\)",
                  r"new BroadcastChannel(\1+'-'+window.StandaloneSession)", page)


def scope_engine_channels(loader, glue):
    loader = once(loader, '\tconst m = ev.data;',
                  '\tconst m = ev.data;\n\tglobalThis.__standaloneSession=m.session;')
    loader = once(loader, 'w.postMessage({ wasmPagePort: ch.port2 }, [ch.port2]);',
                  'w.postMessage({ wasmPagePort: ch.port2, standaloneSession:m.session }, [ch.port2]);')
    glue = once(glue, 'pagePort=e.data.wasmPagePort;e.stopImmediatePropagation()',
                'pagePort=e.data.wasmPagePort;globalThis.__standaloneSession=e.data.standaloneSession;e.stopImmediatePropagation()')
    glue = once(glue, 'const c=new BroadcastChannel(name);',
                "if(!globalThis.__standaloneSession)return;const c=new BroadcastChannel(name+'-'+globalThis.__standaloneSession);")
    return loader, glue
