"""Local snapshot server with preflight checks, isolation, ranges and batch I/O."""
import argparse
import gzip
import io
import json
import mimetypes
import os
import re
import shutil
import stat
import sys
import threading
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

BASE = Path(__file__).resolve().parent
BUILD = '/b/8b0b5899ed'
UPSTREAM = 'https://playgta5.com'
DEFAULT_ROOT = BASE / 'mirror' / 'playgta5.com'
# Kept for scripts which import ROOT and Handler (verify_snapshot.py).
ROOT = DEFAULT_ROOT
OVERRIDES = {
    '/index.html': BASE / 'homepage.html',
    '/data/manifest.json': BASE / 'data-manifest.json',
    BUILD + '/shaders/index.json': BASE / 'shader-index.json',
    **{BUILD + '/' + name: BASE / name for name in
       ('loader.js', 'game.js', 'io_worker.js', 'wgpu_worker.js')},
}
mimetypes.add_type('application/wasm', '.wasm')
mimetypes.add_type('text/javascript', '.js')


def resolve_root(value=None):
    """Accept a site directory, its mirror parent, or an extracted bundle."""
    if value:
        supplied = Path(value).expanduser().resolve()
        if not supplied.is_dir():
            raise ValueError('Snapshot folder does not exist: ' + str(supplied))
        candidates = [supplied, supplied / 'playgta5.com',
                      supplied / 'mirror' / 'playgta5.com',
                      supplied / '.mirror' / 'playgta5.com',
                      supplied / 'mirror', supplied / '.mirror']
    else:
        candidates = [DEFAULT_ROOT, BASE / '.mirror' / 'playgta5.com',
                      BASE / 'mirror', BASE / '.mirror', BASE]
    return next((p for p in candidates if (p / 'data').is_dir() or (p / 'b').is_dir()),
                candidates[0])


def snapshot_status(root, inventory=None):
    """Check the archived inventory against THIS computer, never old reports."""
    if inventory is None:
        inventory = json.loads((BASE / 'snapshot' / 'manifest-sha256.json').read_text(encoding='utf-8'))
    missing, wrong_size = [], []
    root = root.resolve()
    root_exists = root.is_dir()
    for rec in inventory:
        name = rec['path']
        # These control files are supplied by the checkout, including our fixes.
        if name in OVERRIDES:
            if not OVERRIDES[name].is_file():
                missing.append({'path': name, 'bytes': rec['bytes']})
            continue
        relative = Path(name.lstrip('/'))
        if not root_exists or '..' in relative.parts or relative.drive:
            missing.append({'path': name, 'bytes': rec['bytes']})
            continue
        try:
            info = (root / relative).stat()
        except FileNotFoundError:
            missing.append({'path': name, 'bytes': rec['bytes']})
            continue
        if not stat.S_ISREG(info.st_mode):
            missing.append({'path': name, 'bytes': rec['bytes']})
        elif info.st_size != rec['bytes']:
            wrong_size.append({'path': name, 'expected': rec['bytes'], 'actual': info.st_size})
    wasm = root / (BUILD + '/game.wasm').lstrip('/')
    wasm_valid = False
    if wasm.is_file():
        with wasm.open('rb') as source:
            wasm_valid = source.read(8) == b'\x00asm\x01\x00\x00\x00'
    return {
        'root': str(root), 'build': BUILD, 'expected_files': len(inventory),
        'ready': not missing and not wrong_size and wasm_valid,
        'wasm_valid': wasm_valid, 'missing_count': len(missing),
        'missing_bytes': sum(r['bytes'] for r in missing),
        'wrong_size_count': len(wrong_size), 'missing': missing, 'wrong_size': wrong_size,
        'validation': 'File existence, sizes and WASM signature; gameplay not verified.',
    }


class LocalServer(ThreadingHTTPServer):
    def __init__(self, address, root, inventory=None, status=None, online=False):
        self.root = root.resolve()
        self.inventory = inventory
        self.status_lock = threading.Lock()
        self.online = online
        self.status = status if status is not None else snapshot_status(self.root, inventory)
        super().__init__(address, Handler)

    def refresh_status(self):
        with self.status_lock:
            self.status = snapshot_status(self.root, self.inventory)
            return self.status


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        self.byte_range = None
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def handle(self):
        try:
            super().handle()
        except (ConnectionError, TimeoutError):
            # The I/O worker cancels speculative streams; reloads also close
            # in-flight responses. Neither needs a per-request traceback.
            pass

    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        self.send_header('Accept-Ranges', 'bytes')
        # A reload must pick up fixes to the worker scripts and control files.
        if urlsplit(self.path).path in OVERRIDES or self.path.startswith('/__local/'):
            self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def translate_path(self, path):
        name = unquote(urlsplit(path).path)
        if name in OVERRIDES:
            return str(OVERRIDES[name])
        root = getattr(self.server, 'root', ROOT).resolve()
        file = (root / name.lstrip('/')).resolve()
        if not file.is_relative_to(root):
            return str(root / '__invalid_path__')
        return str(file)

    def response(self, body, content_type, status=200):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        return io.BytesIO(body)

    def upstream_response(self, body=None):
        """Stream the complete live build together; never mix archived scripts."""
        # Origin is fixed. self.path only contributes the path and query.
        url = urlsplit(self.path)
        headers = {'User-Agent': self.headers.get('User-Agent', 'GTA5Web-Local/1.0'),
                   'Accept-Encoding': 'identity'}
        for name in ('Range', 'Content-Type', 'Accept'):
            if name in self.headers:
                headers[name] = self.headers[name]
        # Startup flags are consumed by the page's JS, not the upstream HTML
        # handler. Keep them in the browser URL without fragmenting its cache.
        query = '' if url.path in ('/', '/index.html') else url.query
        request = Request(UPSTREAM + url.path + ('?' + query if query else ''),
                          data=body, headers=headers, method=self.command)
        try:
            source = urlopen(request, timeout=60)
        except HTTPError as exc:
            source = exc  # Preserve upstream 404/416 status and its response body.
        except (OSError, URLError) as exc:
            self.send_error(502, 'Live site unavailable: ' + str(exc))
            return None
        if url.path in ('/', '/index.html') and source.status >= 400:
            status = source.status
            source.close()
            return self.response((
                '<!doctype html><html lang="en"><meta charset="utf-8">'
                '<title>Live game unavailable</title><main>'
                '<h1>The live site could not serve the game</h1>'
                '<p>playgta5.com returned HTTP %d. Local launcher tests do not '
                'establish that the upstream game is available.</p>'
                '<p><a href="/">Retry</a> · <a href="/__local/setup">Local setup</a> · '
                '<a href="https://playgta5.com/">Open source site</a></p></main></html>'
                % status).encode('utf-8'), 'text/html; charset=utf-8', status)
        self.send_response(source.status)
        for name in ('Content-Type', 'Content-Length', 'Content-Encoding', 'Content-Range',
                     'Cache-Control', 'ETag', 'Last-Modified', 'X-Run-Lengths',
                     'X-Uncompressed-Length'):
            value = source.headers.get(name)
            if value is not None:
                self.send_header(name, value)
        self.end_headers()
        return source

    def send_head(self):
        self.byte_range = None  # SimpleHTTPRequestHandler can reuse a connection.
        url = urlsplit(self.path)
        if url.path == '/__local/status.json':
            status = dict(self.server.refresh_status(), online=self.server.online, upstream=UPSTREAM)
            body = json.dumps(status, indent=2).encode('utf-8')
            return self.response(body, 'application/json; charset=utf-8')
        if url.path == '/__local/setup' or (
                url.path in ('/', '/index.html') and
                hasattr(self.server, 'status') and not self.server.online and not self.server.status['ready']):
            return self.response((BASE / 'setup.html').read_bytes(), 'text/html; charset=utf-8')
        if getattr(self.server, 'online', False):
            return self.upstream_response()
        if url.path == '/':
            # The checkout names the entry point homepage.html, not index.html.
            return self.response((BASE / 'homepage.html').read_bytes(), 'text/html; charset=utf-8')
        if not self.headers.get('Range'):
            return super().send_head()
        path = Path(self.translate_path(self.path))
        if not path.is_file():
            self.send_error(404)
            return None
        size = path.stat().st_size
        match = re.fullmatch(r'bytes=(\d*)-(\d*)', self.headers['Range'])
        if match and any(match.groups()):
            start = int(match[1]) if match[1] else max(0, size - int(match[2]))
            end = min(size - 1, int(match[2])) if match[1] and match[2] else size - 1
        else:
            start, end = size, -1
        if start >= size or end < start:
            self.send_response(416)
            self.send_header('Content-Range', 'bytes */%d' % size)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return None
        self.byte_range = (start, end)
        self.send_response(206)
        self.send_header('Content-Type', self.guess_type(str(path)))
        self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, size))
        self.send_header('Content-Length', str(end - start + 1))
        self.end_headers()
        source = path.open('rb')
        source.seek(start)
        return source

    def copyfile(self, source, outputfile):
        if getattr(self.server, 'online', False):
            return shutil.copyfileobj(source, outputfile, length=64 * 1024)
        if self.byte_range is None:
            return super().copyfile(source, outputfile)
        remaining = self.byte_range[1] - self.byte_range[0] + 1
        while remaining:
            chunk = source.read(min(1024 * 1024, remaining))
            if not chunk:
                break
            outputfile.write(chunk)
            remaining -= len(chunk)

    def do_POST(self):
        url = urlsplit(self.path)
        if url.path != '/data/batch':
            self.send_error(404)
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 1024 * 1024:
                self.send_error(413 if length > 1024 * 1024 else 400)
                return
            body = self.rfile.read(length)
            if getattr(self.server, 'online', False):
                source = self.upstream_response(body)
                if source is not None:
                    with source:
                        self.copyfile(source, self.wfile)
                return
            runs = json.loads(body)
            if not isinstance(runs, list) or len(runs) > 1000:
                raise ValueError('invalid batch')
            selected = []
            data_root = (getattr(self.server, 'root', ROOT) / 'data').resolve()
            for run in runs:
                if not isinstance(run, list) or len(run) != 3:
                    raise ValueError('each run must be [file, start, end]')
                name, start, end = run
                if (not isinstance(name, str) or type(start) is not int or type(end) is not int
                        or start < 0 or end < start):
                    raise ValueError('invalid file/range')
                file = (data_root / name).resolve()
                if not file.is_relative_to(data_root) or not file.is_file():
                    raise ValueError('file is outside data/ or missing')
                selected.append((file, start, max(0, min(end + 1, file.stat().st_size) - start)))
            if sum(n for _, _, n in selected) > 64 * 1024 * 1024:
                raise ValueError('batch exceeds 64 MiB')
            output = io.BytesIO()
            for file, start, n in selected:
                with file.open('rb') as source:
                    source.seek(start)
                    output.write(source.read(n))
            body = output.getvalue()
            compressed = parse_qs(url.query).get('gz') == ['1']
            if compressed:
                body = gzip.compress(body, compresslevel=1)
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('X-Run-Lengths', ','.join(str(n) for _, _, n in selected))
            if compressed:
                self.send_header('Content-Encoding', 'gzip')
            self.end_headers()
            self.wfile.write(body)
        except (ValueError, TypeError, OSError) as exc:
            self.send_error(400, str(exc))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', default=os.environ.get('GTA5WEB_ROOT'),
                        help='existing snapshot folder (or set GTA5WEB_ROOT)')
    parser.add_argument('--port', type=int, default=8000, help='localhost port; 0 selects a free port')
    parser.add_argument('--open', action='store_true', help='open the default browser after binding')
    parser.add_argument('--check', action='store_true', help='print current inventory; exit 1 if incomplete')
    parser.add_argument('--online', action='store_true',
                        help='stream the current live site instead of using the archived snapshot')
    parser.add_argument('--profile', choices=('low', 'standard'), default='low',
                        help='online startup profile; low uses two cores and skips persistent cache')
    options = parser.parse_args(argv)
    try:
        root = resolve_root(options.root)
        status = snapshot_status(root)
        if options.check:
            print(json.dumps(status, indent=2))
            return 0 if status['ready'] else 1
        server = LocalServer(('127.0.0.1', options.port), root, status=status, online=options.online)
    except (OSError, ValueError) as exc:
        print('Startup failed: %s' % exc, file=sys.stderr)
        return 1
    address = 'http://localhost:%d/' % server.server_port
    if options.online and options.profile == 'low':
        address += '?low=1&cores=2&nocache=1'
    print('Snapshot folder: %s' % root, flush=True)
    print('File check: %d missing; %d wrong size; WASM signature %s' % (
        status['missing_count'], status['wrong_size_count'],
        'valid' if status['wasm_valid'] else 'missing/invalid'), flush=True)
    if options.online:
        print('Online mode: streaming the live build from %s; internet required.' % UPSTREAM, flush=True)
    elif not status['ready']:
        print('Game files are incomplete. Opening setup; gameplay is unavailable.', flush=True)
    print('Local server: %s (Ctrl+C to stop)' % address, flush=True)
    if options.open:
        webbrowser.open(address)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
