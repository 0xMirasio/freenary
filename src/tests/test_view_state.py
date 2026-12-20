"""View state: saved per user, validated, and part of the profile backup."""
import hashlib
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server
import backup


class ViewStateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        server.init_state()
        with server.db_connect() as db:
            for uid, name in ((2, 'alice'), (3, 'bob')):
                db.execute("INSERT INTO users(id,name,email,salt,password_hash,created_at) VALUES(?,?,?,?,?,1)", (uid, name, f'{name}@x.fr', b'0', b'0'))
                db.execute('INSERT INTO sessions VALUES(?,?,?)', (hashlib.sha256(name.encode()).hexdigest(), uid, int(time.time()) + 600))
        self.http = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.addCleanup(self.http.server_close); self.addCleanup(self.http.shutdown)
        self.base = f'http://127.0.0.1:{self.http.server_port}'

    def call(self, path, body=None, cookie='alice'):
        request = Request(self.base + path, data=None if body is None else json.dumps(body).encode(),
                          headers={'Content-Type': 'application/json', 'Cookie': 'freenary_session=' + cookie})
        try:
            with urlopen(request) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            return error.code, json.load(error)

    def test_save_restore_forget_and_isolation(self):
        self.assertEqual(self.call('/api/view-state'), (200, {'state': {}}))
        status, data = self.call('/api/view-state', {'state': {'real.value.range': '1m', 'real.positions.sort': {'key': 'value', 'direction': 'asc'}, 'trading.volume': False}})
        self.assertEqual(status, 200)
        self.assertEqual(self.call('/api/view-state')[1]['state'], {'real.value.range': '1m', 'real.positions.sort': {'key': 'value', 'direction': 'asc'}, 'trading.volume': False})
        self.call('/api/view-state', {'state': {'real.value.range': '6m', 'trading.volume': None}})
        self.assertEqual(self.call('/api/view-state')[1]['state'], {'real.value.range': '6m', 'real.positions.sort': {'key': 'value', 'direction': 'asc'}})
        self.assertEqual(self.call('/api/view-state', cookie='bob')[1]['state'], {})
        self.assertEqual(self.call('/api/view-state', {'state': {'bad key!': 1}})[0], 400)
        self.assertEqual(self.call('/api/view-state', {'state': {'k': 'x' * 3000}})[0], 400)

    def test_view_state_is_in_the_backup(self):
        self.call('/api/view-state', {'state': {'comparison.range': 'ytd', 'virtual.book': '2'}})
        with server.db_connect() as db:
            dump = backup.export_profile(db, 2)
        self.assertIn('view_state', dump['tables'])
        with server.db_connect() as db:
            db.execute('BEGIN IMMEDIATE')
            backup.import_profile(db, 3, json.loads(json.dumps(dump)), server.account_service._erase)
        # Alice has no virtual book here: unknown keys stay as they were (the page falls back to the default).
        self.assertEqual(self.call('/api/view-state', cookie='bob')[1]['state'], {'comparison.range': 'ytd', 'virtual.book': '2'})

    def test_book_keys_in_the_view_state_follow_the_import(self):
        server.paper_service.create_book(2, 'A', 10)
        other = server.paper_service.create_book(2, 'B', 10)
        self.call('/api/view-state', {'state': {'virtual.book': str(other), 'comparison.books': f'2,{other}'}})
        with server.db_connect() as db:
            dump = backup.export_profile(db, 2)
            db.execute('BEGIN IMMEDIATE')
            backup.import_profile(db, 3, json.loads(json.dumps(dump)), server.account_service._erase)
        copy = [b['key'] for b in server.paper_service.books(3)]
        self.assertEqual(self.call('/api/view-state', cookie='bob')[1]['state'], {'virtual.book': str(copy[1]), 'comparison.books': f'3,{copy[1]}'})


if __name__ == '__main__':
    unittest.main()
