"""Server regression tests using tiny fixtures, not GTA engine/gameplay tests."""
import gzip
import http.client
import io
import json
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import patch

from serve_local import BASE, BUILD, LocalServer, resolve_root, snapshot_status


class SnapshotTests(unittest.TestCase):
    def test_missing_engine_is_not_ready_even_with_empty_inventory(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertFalse(snapshot_status(Path(folder), [])['ready'])

    def test_current_disk_state_overrides_historical_success(self):
        with tempfile.TemporaryDirectory() as folder:
            records = [{'path': BUILD + '/game.wasm', 'bytes': 8}]
            s = snapshot_status(Path(folder), records)
            self.assertFalse(s['ready'])
            self.assertEqual(s['missing_count'], 1)
            self.assertEqual(s['missing_bytes'], 8)

    def test_invalid_wasm_of_correct_size_is_not_ready(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            wasm = root / (BUILD + '/game.wasm').lstrip('/')
            wasm.parent.mkdir(parents=True)
            wasm.write_bytes(b'not wasm')
            s = snapshot_status(root, [{'path': BUILD + '/game.wasm', 'bytes': 8}])
            self.assertEqual(s['wrong_size_count'], 0)
            self.assertFalse(s['wasm_valid'])
            self.assertFalse(s['ready'])

    def test_wrong_sizes_are_reported(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'file').write_bytes(b'abc')
            s = snapshot_status(root, [{'path': '/file', 'bytes': 9}])
            self.assertEqual(s['wrong_size'], [{'path': '/file', 'expected': 9, 'actual': 3}])

    def test_mirror_parent_and_extracted_bundle_are_recognized(self):
        with tempfile.TemporaryDirectory(prefix='snapshot with spaces ') as folder:
            root = Path(folder).resolve()
            site = root / '.mirror' / 'playgta5.com'
            (site / 'data').mkdir(parents=True)
            for supplied in (root, root / '.mirror', site):
                with self.subTest(supplied=supplied):
                    self.assertEqual(resolve_root(str(supplied)), site)

    def test_nonexistent_explicit_path_is_an_error(self):
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaisesRegex(ValueError, 'does not exist'):
                resolve_root(str(Path(folder) / 'missing'))


class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='gta5web server ')
        cls.root = Path(cls.temp.name)
        cls.data = b'abcdefghijklmnopqrstuvwxyz'
        (cls.root / 'data').mkdir()
        (cls.root / 'data' / 'file.bin').write_bytes(cls.data)
        wasm = cls.root / (BUILD + '/game.wasm').lstrip('/')
        wasm.parent.mkdir(parents=True)
        wasm.write_bytes(b'\x00asm\x01\x00\x00\x00')
        cls.inventory = [{'path': BUILD + '/game.wasm', 'bytes': 8},
                         {'path': '/data/file.bin', 'bytes': len(cls.data)}]
        cls.server = LocalServer(('127.0.0.1', 0), cls.root, cls.inventory)
        cls.worker = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.worker.start()
        cls.origin = 'http://127.0.0.1:%d' % cls.server.server_port
        cls.empty = cls.root / 'empty'
        cls.empty.mkdir()
        cls.empty_server = LocalServer(('127.0.0.1', 0), cls.empty, cls.inventory)
        cls.empty_worker = threading.Thread(target=cls.empty_server.serve_forever, daemon=True)
        cls.empty_worker.start()
        cls.empty_origin = 'http://127.0.0.1:%d' % cls.empty_server.server_port

    @classmethod
    def tearDownClass(cls):
        for server, worker in ((cls.server, cls.worker), (cls.empty_server, cls.empty_worker)):
            server.shutdown()
            server.server_close()
            worker.join()
        cls.temp.cleanup()

    def test_fresh_clone_opens_setup_instead_of_404(self):
        with urlopen(self.empty_origin + '/', timeout=10) as r:
            self.assertEqual(r.status, 200)
            self.assertIn(b'Local setup', r.read())
            self.assertEqual(r.headers['Cross-Origin-Opener-Policy'], 'same-origin')
            self.assertEqual(r.headers['Cross-Origin-Embedder-Policy'], 'require-corp')

    def test_complete_fixture_serves_checkout_entrypoint(self):
        with urlopen(self.origin + '/', timeout=10) as r:
            self.assertEqual(r.read(), (BASE / 'homepage.html').read_bytes())

    def test_worker_scripts_are_available_without_copying_to_mirror(self):
        with urlopen(self.origin + BUILD + '/loader.js', timeout=10) as r:
            self.assertEqual(r.read(), (BASE / 'loader.js').read_bytes())
            self.assertEqual(r.headers['Content-Type'], 'text/javascript')
            self.assertEqual(r.headers['Cache-Control'], 'no-store')

    def test_status_reports_missing_files(self):
        with urlopen(self.empty_origin + '/__local/status.json', timeout=10) as r:
            s = json.load(r)
            self.assertFalse(s['ready'])
            self.assertEqual(s['missing_count'], 2)

    def test_setup_page_remains_available_for_complete_fixture(self):
        with urlopen(self.origin + '/__local/setup', timeout=10) as r:
            self.assertIn(b'Local setup', r.read())

    def test_wasm_mime_and_range(self):
        req = Request(self.origin + BUILD + '/game.wasm', headers={'Range': 'bytes=0-7'})
        with urlopen(req, timeout=10) as r:
            self.assertEqual(r.status, 206)
            self.assertEqual(r.headers['Content-Type'], 'application/wasm')
            self.assertEqual(r.read(), b'\x00asm\x01\x00\x00\x00')

    def test_open_suffix_and_clipped_ranges(self):
        for value, expected in [('bytes=3-', self.data[3:]), ('bytes=-3', self.data[-3:]),
                                ('bytes=20-9999', self.data[20:])]:
            with self.subTest(value=value):
                with urlopen(Request(self.origin + '/data/file.bin', headers={'Range': value}), timeout=10) as r:
                    self.assertEqual(r.status, 206)
                    self.assertEqual(r.read(), expected)

    def test_invalid_ranges_return_416_with_total_length(self):
        for value in ('bytes=99-', 'bytes=-0', 'bytes=7-2', 'bytes=', 'bytes=0-1,3-4'):
            with self.subTest(value=value), self.assertRaises(HTTPError) as caught:
                urlopen(Request(self.origin + '/data/file.bin', headers={'Range': value}), timeout=10)
            self.assertEqual(caught.exception.code, 416)
            self.assertEqual(caught.exception.headers['Content-Range'], 'bytes */26')
            caught.exception.close()

    def test_head_has_correct_range_length_and_no_body(self):
        req = Request(self.origin + '/data/file.bin', method='HEAD', headers={'Range': 'bytes=3-6'})
        with urlopen(req, timeout=10) as r:
            self.assertEqual(r.status, 206)
            self.assertEqual(r.headers['Content-Length'], '4')
            self.assertEqual(r.read(), b'')

    def test_plain_and_gzip_batches_preserve_run_boundaries(self):
        body = json.dumps([['file.bin', 0, 3], ['file.bin', 24, 99], ['file.bin', 99, 100]]).encode()
        for query in ('', '?gz=1&c=1&v=test'):
            with self.subTest(query=query):
                with urlopen(Request(self.origin + '/data/batch' + query, data=body), timeout=10) as r:
                    result = r.read()
                    if query:
                        self.assertEqual(r.headers['Content-Encoding'], 'gzip')
                        result = gzip.decompress(result)
                    self.assertEqual(r.headers['X-Run-Lengths'], '4,2,0')
                    self.assertEqual(result, self.data[:4] + self.data[24:])

    def test_malformed_batches_return_400_without_crashing(self):
        for runs in ({}, [None], [['file.bin', '0', 2]], [['file.bin', True, 2]],
                     [['../outside', 0, 1]], [['file.bin', -1, 1]], [['file.bin', 5, 2]]):
            with self.subTest(runs=runs), self.assertRaises(HTTPError) as caught:
                urlopen(Request(self.origin + '/data/batch', data=json.dumps(runs).encode()), timeout=10)
            self.assertEqual(caught.exception.code, 400)
            caught.exception.close()

    def test_invalid_content_length_returns_400(self):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=10)
        try:
            connection.request('POST', '/data/batch', body=b'[]', headers={'Content-Length': 'invalid'})
            response = connection.getresponse()
            self.assertEqual(response.status, 400)
            response.read()
        finally:
            connection.close()

    def test_url_traversal_cannot_read_files_outside_snapshot(self):
        for path in ('/../serve_local.py', '/%2e%2e/serve_local.py'):
            with self.subTest(path=path), self.assertRaises(HTTPError) as caught:
                urlopen(self.origin + path, timeout=10)
            self.assertEqual(caught.exception.code, 404)
            caught.exception.close()

    def test_online_mode_forwards_current_page_instead_of_archived_controls(self):
        response = io.BytesIO(b'current live build')
        response.status = 200
        response.headers = {'Content-Type': 'text/html', 'Content-Length': '18'}
        self.empty_server.online = True
        try:
            with patch('serve_local.urlopen', return_value=response) as upstream:
                with urlopen(self.empty_origin + '/?low=1&cores=2&nocache=1', timeout=10) as r:
                    self.assertEqual(r.read(), b'current live build')
                    self.assertEqual(r.headers['Cross-Origin-Embedder-Policy'], 'require-corp')
                request = upstream.call_args.args[0]
                self.assertEqual(request.full_url, 'https://playgta5.com/')
        finally:
            self.empty_server.online = False

    def test_online_homepage_reports_upstream_522_with_setup_link(self):
        failure = HTTPError('https://playgta5.com/', 522, 'timeout', {}, io.BytesIO(b'origin timeout'))
        self.empty_server.online = True
        try:
            with patch('serve_local.urlopen', side_effect=failure):
                with self.assertRaises(HTTPError) as caught:
                    urlopen(self.empty_origin + '/', timeout=10)
                self.assertEqual(caught.exception.code, 522)
                self.assertIn(b'/__local/setup', caught.exception.read())
                caught.exception.close()
        finally:
            self.empty_server.online = False

    def test_online_mode_preserves_range_request_and_response(self):
        response = io.BytesIO(b'live')
        response.status = 206
        response.headers = {'Content-Type': 'application/wasm', 'Content-Length': '4',
                            'Content-Range': 'bytes 0-3/999'}
        self.empty_server.online = True
        try:
            with patch('serve_local.urlopen', return_value=response) as upstream:
                req = Request(self.empty_origin + BUILD + '/game.wasm', headers={'Range': 'bytes=0-3'})
                with urlopen(req, timeout=10) as r:
                    self.assertEqual(r.status, 206)
                    self.assertEqual(r.read(), b'live')
                    self.assertEqual(r.headers['Content-Range'], 'bytes 0-3/999')
                self.assertEqual(upstream.call_args.args[0].get_header('Range'), 'bytes=0-3')
        finally:
            self.empty_server.online = False

    def test_online_mode_forwards_batch_body_and_compression(self):
        compressed = gzip.compress(b'live')
        response = io.BytesIO(compressed)
        response.status = 200
        response.headers = {'Content-Length': str(len(compressed)), 'X-Run-Lengths': '4', 'Content-Encoding': 'gzip'}
        self.empty_server.online = True
        try:
            with patch('serve_local.urlopen', return_value=response) as upstream:
                body = b'[["file.bin",0,3]]'
                with urlopen(Request(self.empty_origin + '/data/batch?gz=1', data=body), timeout=10) as r:
                    self.assertEqual(gzip.decompress(r.read()), b'live')
                    self.assertEqual(r.headers['X-Run-Lengths'], '4')
                request = upstream.call_args.args[0]
                self.assertEqual(request.get_method(), 'POST')
                self.assertEqual(request.data, body)
                self.assertEqual(request.full_url, 'https://playgta5.com/data/batch?gz=1')
        finally:
            self.empty_server.online = False


if __name__ == '__main__':
    unittest.main()
