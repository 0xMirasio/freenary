import hashlib
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.request import Request, urlopen
from urllib.error import HTTPError
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class ResetGraphTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports', 'CACHE': {}, 'HISTORY_LOCKS': {}}.items():
            p = patch.object(server, key, value)
            p.start()
            self.addCleanup(p.stop)
        server.init_state()
        with server.db_connect() as db:
            db.execute("INSERT INTO users VALUES(2,'Alice','alice@example.com',X'00',X'00',1)")
            for uid in (1, 2):
                db.execute('INSERT INTO portfolio_snapshots VALUES(?,1,100)', (uid,))
                db.execute("INSERT INTO asset_snapshots VALUES(?,'cash',1,100)", (uid,))
            db.execute('INSERT INTO sessions VALUES(?,2,?)', (hashlib.sha256(b'test').hexdigest(), int(time.time())+60))
        self.csv = 'ISIN;groups_name;total_share;PRU\nLIQUIDITY_EURO;CTO;100;NONE\n'
        server.save_import(2, self.csv, 'cash.csv')
        self.source = str(server.IMPORTS/'user_2.csv')
        server.CACHE[self.source] = {'old': True}
        self.http = server.ThreadingHTTPServer(('127.0.0.1',0), server.Handler)
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_http)

    def stop_http(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join()

    def request(self, body, cookie=True):
        headers = {'Content-Type':'application/json'}
        if cookie:
            headers['Cookie'] = 'freenary_session=test'
        request = Request(f'http://127.0.0.1:{self.http.server_port}/api/portfolio/reset-graph', data=json.dumps(body).encode(), headers=headers)
        return urlopen(request)

    def test_authentication_and_explicit_confirmation_are_required(self):
        for body, cookie, status in (({'confirmed':True},False,401), ({},True,400), ({'confirmed':'true'},True,400), ({'confirmed':False},True,400)):
            with self.assertRaises(HTTPError) as exc:
                self.request(body,cookie)
            self.assertEqual(exc.exception.code,status)
        with server.db_connect() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM portfolio_snapshots WHERE user_id=2').fetchone()[0],1)
        self.assertIn(self.source, server.CACHE)

    def test_reset_preserves_positions_and_other_users_and_restarts_history(self):
        with self.request({'confirmed':True, 'user_id':1}) as response:
            self.assertEqual(json.load(response), {'ok':True})
        with server.db_connect() as db:
            for table in ('portfolio_snapshots','asset_snapshots'):
                self.assertEqual(db.execute(f'SELECT COUNT(*) FROM {table} WHERE user_id=2').fetchone()[0],0)
                self.assertEqual(db.execute(f'SELECT COUNT(*) FROM {table} WHERE user_id=1').fetchone()[0],1)
            self.assertEqual(db.execute('SELECT csv_text FROM portfolios WHERE user_id=2').fetchone()[0],self.csv)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM users').fetchone()[0],2)
        self.assertEqual(Path(self.source).read_text(),self.csv)
        self.assertNotIn(self.source,server.CACHE)
        with patch.object(server,'fx_rates',return_value={'EUR':1,'USD':1}), patch.object(server,'ensure_icon',return_value=False):
            portfolio=server.build_portfolio(2)
        self.assertEqual(len(portfolio['series']),1)
        self.assertEqual(portfolio['value'],100)
        self.assertEqual(len(portfolio['assets']),1)

    def test_reset_waits_for_inflight_observation(self):
        started=threading.Event()
        done=threading.Event()
        def reset():
            started.set()
            server.reset_graph(2)
            done.set()
        with server.portfolio_lock(2):
            thread=threading.Thread(target=reset)
            thread.start()
            self.assertTrue(started.wait(1))
            self.assertFalse(done.wait(.05))
            with server.db_connect() as db:
                db.execute('INSERT INTO portfolio_snapshots VALUES(2,2,150)')
        thread.join(2)
        self.assertTrue(done.is_set())
        with server.db_connect() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM portfolio_snapshots WHERE user_id=2').fetchone()[0],0)
