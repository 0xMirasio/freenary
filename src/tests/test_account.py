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


class AccountTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        server.init_state()
        with server.db_connect() as db:
            for uid, name in ((2, 'alice'), (3, 'bob')):
                salt = bytes([uid]) * 16
                db.execute("INSERT INTO users(id,name,email,salt,password_hash,created_at) VALUES(?,?,?,?,?,1)",
                           (uid, name.title() + ' Dupont', f'{name}@example.com', salt, server.password_digest('secret-pass', salt)))
                db.execute('INSERT INTO sessions VALUES(?,?,?)', (hashlib.sha256(name.encode()).hexdigest(), uid, int(time.time()) + 600))
                db.execute('INSERT INTO sessions VALUES(?,?,?)', (hashlib.sha256((name + '2').encode()).hexdigest(), uid, int(time.time()) + 600))
                db.execute("INSERT INTO trading_watchlist VALUES(?,?)", (uid, 'AAPL'))
                db.execute("INSERT INTO portfolio_snapshots VALUES(?,1,10)", (uid,))
                db.execute("INSERT INTO news_tokens(user_id,name,token,token_hash,created_at) VALUES(?,?,?,?,1)", (uid, 'k', f't{uid}', f'h{uid}'))
        self.http = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.addCleanup(self.http.server_close); self.addCleanup(self.http.shutdown)
        self.base = f'http://127.0.0.1:{self.http.server_port}'

    def call(self, path, body=None, cookie='alice'):
        headers = {'Content-Type': 'application/json', 'Cookie': 'freenary_session=' + cookie}
        request = Request(self.base + path, data=None if body is None else json.dumps(body).encode(), headers=headers)
        try:
            with urlopen(request) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            return error.code, json.load(error)

    def count(self, table, uid):
        with server.db_connect() as db:
            return db.execute(f'SELECT COUNT(*) FROM {table} WHERE user_id=?', (uid,)).fetchone()[0]

    def test_requires_session(self):
        with self.assertRaises(HTTPError) as error:
            urlopen(Request(self.base + '/api/account/profile', data=b'{}', headers={'Content-Type': 'application/json'}))
        self.assertEqual(error.exception.code, 401)

    def test_profile_and_settings(self):
        me = self.call('/api/auth/me')[1]['user']
        self.assertEqual((me['firstName'], me['lastName'], me['settings']), ('Alice', 'Dupont', {'theme': 'sauge', 'lang': 'fr'}))
        status, result = self.call('/api/account/profile', {'firstName': 'Alicia', 'lastName': 'Martin', 'email': 'ALICIA@example.com'})
        self.assertEqual((status, result['user']['name'], result['user']['email']), (200, 'Alicia Martin', 'alicia@example.com'))
        self.assertEqual(self.call('/api/account/profile', {'firstName': 'A', 'lastName': 'B', 'email': 'bob@example.com'})[0], 400)
        self.assertEqual(self.call('/api/account/profile', {'firstName': 'A', 'lastName': 'B', 'email': 'nope'})[0], 400)
        self.assertEqual(self.call('/api/account/settings', {'theme': 'nuit', 'lang': 'en'})[1]['settings'], {'theme': 'nuit', 'lang': 'en'})
        self.assertEqual(self.call('/api/account/settings', {'theme': 'neon'})[0], 400)
        self.assertEqual(self.call('/api/account/settings', {'lang': 'de'})[0], 400)
        self.assertEqual(self.call('/api/auth/me')[1]['user']['settings'], {'theme': 'nuit', 'lang': 'en'})

    def test_password(self):
        self.assertEqual(self.call('/api/account/password', {'current': 'wrong', 'password': 'new-password-1'})[0], 400)
        self.assertEqual(self.call('/api/account/password', {'current': 'secret-pass', 'password': 'short'})[0], 400)
        self.assertEqual(self.call('/api/account/password', {'current': 'secret-pass', 'password': 'new-password-1'})[0], 200)
        self.assertEqual(self.call('/api/auth/me', cookie='alice')[0], 200)
        self.assertEqual(self.call('/api/auth/me', cookie='alice2')[0], 401)
        self.assertEqual(self.call('/api/auth/login', {'email': 'alice@example.com', 'password': 'new-password-1'}, 'x')[0], 200)

    def test_reset_and_delete_are_isolated(self):
        self.assertEqual(self.call('/api/account/reset', {'password': 'nope'})[0], 400)
        self.assertEqual(self.count('trading_watchlist', 2), 1)
        self.assertEqual(self.call('/api/account/reset', {'password': 'secret-pass'})[0], 200)
        for table in ('trading_watchlist', 'portfolio_snapshots', 'news_tokens'):
            self.assertEqual(self.count(table, 2), 0); self.assertEqual(self.count(table, 3), 1)
        self.assertEqual(self.call('/api/auth/me')[0], 200)
        self.assertEqual(self.call('/api/account/delete', {'password': 'bad'})[0], 400)
        self.assertEqual(self.call('/api/account/delete', {'password': 'secret-pass'})[0], 200)
        self.assertEqual(self.call('/api/auth/me')[0], 401)
        with server.db_connect() as db:
            self.assertIsNone(db.execute('SELECT 1 FROM users WHERE id=2').fetchone())
            self.assertIsNotNone(db.execute('SELECT 1 FROM users WHERE id=3').fetchone())
        self.assertEqual(self.call('/api/auth/me', cookie='bob')[0], 200)


if __name__ == '__main__':
    unittest.main()
