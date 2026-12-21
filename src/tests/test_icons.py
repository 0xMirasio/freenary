"""Logos: kept in the persistent state folder, several sources, no endless retries."""
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class Response:
    def __init__(self, data): self.data = data
    def read(self): return self.data
    def __enter__(self): return self
    def __exit__(self, *args): return False


class IconTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        (root / 'public').mkdir()
        shipped = patch.object(server, 'PUBLIC', root / 'public'); shipped.start(); self.addCleanup(shipped.stop)  # no logo shipped
        server.init_state()
        server.ICON_ATTEMPTS.clear()
        self.urls = []

    def fake(self, working):
        def opener(request, timeout=0):
            self.urls.append(request.full_url)
            for marker in working:
                if marker in request.full_url:
                    return Response(b'\x89PNG' + b'x' * 200)
            raise HTTPError(request.full_url, 404, 'not found', {}, None)
        return patch.object(server, 'urlopen', opener)

    def test_logo_is_saved_in_the_state_folder_and_found_again(self):
        with self.fake(['image-stock/NVDA.png']):
            self.assertTrue(server.ensure_icon('NVDA', 'NVDA', ''))
        self.assertTrue((server.STATE / 'icons' / 'NVDA.png').exists())
        self.urls.clear()
        with self.fake([]):
            self.assertTrue(server.ensure_icon('NVDA', 'NVDA', ''))  # already there: no download
        self.assertEqual(self.urls, [])

    def test_sources_are_tried_in_order(self):
        with self.fake(['image-stock/ASML.png']):  # the exchange-suffixed symbol is unknown, the bare ticker is
            self.assertTrue(server.ensure_icon('ASML.AS', 'ASML.AS', ''))
        self.assertEqual([u.rsplit('/', 1)[-1] for u in self.urls], ['ASML.AS.png', 'ASML.png'])
        self.urls.clear()
        with self.fake(['favicons']):  # a fund without a stock logo: the issuer's site, deduced from its name
            self.assertTrue(server.ensure_icon('XS2940466316', 'BTCN.AS', '', 'iShares Bitcoin ETP'))
        self.assertIn('ishares.com', self.urls[-1])
        with self.fake([]):
            self.assertFalse(server.ensure_icon('UNKNOWN1', 'ZZZZ', '', 'Some Company'))

    def test_missing_logos_are_looked_up_once_per_retry_delay(self):
        items = [('KO', 'KO', 'Coca-Cola'), ('O', 'O', 'Realty Income')]
        with self.fake(['image-stock/KO.png']):
            self.assertEqual(server.fetch_missing_icons(items), 1)
        self.urls.clear()
        with self.fake(['image-stock/']):
            self.assertEqual(server.fetch_missing_icons(items), 0)  # KO is saved, O is not retried yet
        self.assertEqual(len(self.urls), 0)
        server.ICON_ATTEMPTS['O'] -= server.ICON_RETRY_SECONDS + 1
        with self.fake(['image-stock/O.png']):
            self.assertEqual(server.fetch_missing_icons(items), 1)
        self.assertGreater(len(self.urls), 0)

    def test_server_serves_the_saved_logo(self):
        (server.STATE / 'icons').mkdir(parents=True, exist_ok=True)
        (server.STATE / 'icons' / 'KO.png').write_bytes(b'\x89PNG' + b'k' * 100)
        http = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        threading.Thread(target=http.serve_forever, daemon=True).start()
        self.addCleanup(http.server_close); self.addCleanup(http.shutdown)
        with urlopen(f'http://127.0.0.1:{http.server_port}/icons/KO.png') as response:
            self.assertEqual(response.read()[:4], b'\x89PNG')
        with self.assertRaises(HTTPError):
            urlopen(f'http://127.0.0.1:{http.server_port}/icons/none.png')


if __name__ == '__main__':
    unittest.main()
