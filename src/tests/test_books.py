"""Several virtual portfolios per user, multi-line comparison and whole-profile backup."""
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
from paper import compare_many


def offline(_):
    raise ValueError('offline')


class BookTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        quote = patch.object(server.paper_service, 'quote', offline); quote.start(); self.addCleanup(quote.stop)
        rate = patch.object(server.paper_service, 'usd_rate', None); rate.start(); self.addCleanup(rate.stop)
        server.init_state()
        with server.db_connect() as db:
            for uid, name in ((2, 'alice'), (3, 'bob')):
                salt = bytes([uid]) * 16
                db.execute("INSERT INTO users(id,name,email,salt,password_hash,created_at) VALUES(?,?,?,?,?,1)",
                           (uid, name.title(), f'{name}@example.com', salt, server.password_digest('secret-pass', salt)))
                db.execute('INSERT INTO sessions VALUES(?,?,?)', (hashlib.sha256(name.encode()).hexdigest(), uid, int(time.time()) + 600))
        self.http = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.addCleanup(self.http.server_close); self.addCleanup(self.http.shutdown)
        self.base = f'http://127.0.0.1:{self.http.server_port}'

    def call(self, path, body=None, cookie='alice', raw=False):
        headers = {'Content-Type': 'application/json', 'Cookie': 'freenary_session=' + cookie}
        request = Request(self.base + path, data=None if body is None else json.dumps(body).encode(), headers=headers)
        try:
            with urlopen(request) as response:
                return response.status, (response.read() if raw else json.load(response))
        except HTTPError as error:
            return error.code, json.load(error)

    def test_legacy_portfolio_becomes_virtuel_1(self):
        server.paper_service.create(2, 1000)
        books = server.paper_service.books(2)
        self.assertEqual([(b['key'], b['name'], b['value']) for b in books], [(2, 'Virtuel 1', 1000)])
        self.assertEqual(self.call('/api/virtual')[1]['portfolio'], 2)

    def test_create_switch_rename_delete_and_isolation(self):
        status, first = self.call('/api/virtual/portfolios/create', {'name': 'Virtuel 1', 'initialCash': 1000})
        self.assertEqual((status, first['portfolio']), (200, 2))  # the first book keeps the user's id
        status, second = self.call('/api/virtual/portfolios/create', {'name': 'Tech IA Virtuel_100k', 'initialCash': 100000})
        key = second['portfolio']
        self.assertLess(key, 0)
        self.assertEqual(self.call('/api/virtual/portfolios/create', {'name': 'tech ia virtuel_100k', 'initialCash': 5})[0], 400)
        # Operations target the chosen book only.
        self.assertEqual(self.call('/api/virtual/trade', {'portfolio': key, 'identifier': 'TEST', 'side': 'buy', 'shares': 10, 'price': 100})[0], 200)
        shown = self.call(f'/api/virtual?portfolio={key}')[1]
        self.assertEqual((shown['portfolio'], shown['account']['cash'], len(shown['positions'])), (key, 99000, 1))
        default = self.call('/api/virtual')[1]
        self.assertEqual((default['portfolio'], default['account']['cash'], default['positions']), (2, 1000, []))
        # Another user can neither read nor change it.
        self.assertEqual(self.call(f'/api/virtual?portfolio={key}', cookie='bob')[1]['account'], None)
        self.assertEqual(self.call('/api/virtual/trade', {'portfolio': key, 'identifier': 'TEST', 'side': 'buy', 'shares': 1, 'price': 1}, cookie='bob')[0], 400)
        self.assertEqual(self.call('/api/virtual/portfolios/delete', {'portfolio': key, 'confirmed': True}, cookie='bob')[0], 400)
        # Rename, then delete.
        status, renamed = self.call('/api/virtual/portfolios/rename', {'portfolio': 2, 'name': 'Prudent'})
        self.assertEqual([b['name'] for b in renamed['portfolios']], ['Prudent', 'Tech IA Virtuel_100k'])
        self.assertEqual(self.call('/api/virtual/portfolios/delete', {'portfolio': key})[0], 400)
        status, left = self.call('/api/virtual/portfolios/delete', {'portfolio': key, 'confirmed': True})
        self.assertEqual([b['key'] for b in left['portfolios']], [2])
        with server.db_connect() as db:
            for table in ('paper_accounts', 'paper_positions', 'paper_trades', 'paper_snapshots'):
                self.assertEqual(db.execute(f'SELECT COUNT(*) FROM {table} WHERE user_id=?', (key,)).fetchone()[0], 0)
        # A deleted selection falls back to the default book.
        self.assertEqual(self.call(f'/api/virtual?portfolio={key}')[1]['portfolio'], 2)

    def test_comparison_of_several_books(self):
        real = {'series': [{'time': 1000, 'value': 100}, {'time': int(time.time() * 1000) + 10**6, 'value': 110}], 'assets': [], 'issues': [], 'value': 110}
        built = patch.object(server, 'build_portfolio', return_value=real); built.start(); self.addCleanup(built.stop)
        a = self.call('/api/virtual/portfolios/create', {'name': 'A', 'initialCash': 1000})[1]['portfolio']
        b = self.call('/api/virtual/portfolios/create', {'name': 'B', 'initialCash': 500})[1]['portfolio']
        data = self.call('/api/comparison')[1]
        self.assertEqual(data['selected'], [a])  # first book by default
        data = self.call(f'/api/comparison?portfolios={a},{b},999')[1]
        self.assertEqual(data['selected'], [a, b])
        self.assertEqual([v['name'] for v in data['virtuals']], ['A', 'B'])
        self.assertIn(f'v{b}', data['series'][-1])
        points = compare_many({'real': [{'time': 1, 'value': 100}, {'time': 3, 'value': 110}],
                               'v1': [{'time': 2, 'value': 50}, {'time': 4, 'value': 25}]})
        self.assertEqual([p['time'] for p in points], [2, 3, 4])
        self.assertEqual(points[-1], {'time': 4, 'real': 10.000000000000009, 'v1': -50.0})

    def test_backup_round_trip(self):
        self.call('/api/virtual/portfolios/create', {'name': 'Base', 'initialCash': 1000})
        tech = self.call('/api/virtual/portfolios/create', {'name': 'Tech', 'initialCash': 2000})[1]['portfolio']
        self.call('/api/virtual/trade', {'portfolio': tech, 'identifier': 'NVDA', 'side': 'buy', 'shares': 2, 'price': 100})
        with server.db_connect() as db:
            db.execute("INSERT INTO portfolios VALUES(2,'ISIN;groups_name;total_share;PRU\nFR0000120271;PEA;3;50\n','pf.csv',1)")
            db.execute('INSERT INTO portfolio_snapshots VALUES(2,1000,150)')
            db.execute("INSERT INTO trading_folders(id,user_id,name,parent_id,position) VALUES(40,2,'Tech',NULL,0)")
            db.execute("INSERT INTO trading_folders(id,user_id,name,parent_id,position) VALUES(41,2,'IA',40,0)")
            db.execute("INSERT INTO trading_order VALUES(2,'NVDA',41,0)")
            db.execute("INSERT INTO news_tokens(user_id,name,token,token_hash,created_at) VALUES(2,'k','secret','hash',1)")
        status, raw = self.call('/api/account/export', raw=True)
        self.assertEqual(status, 200)
        dump = json.loads(raw)
        self.assertEqual(dump['format'], 'freenary-backup')
        self.assertEqual([b['name'] for b in dump['books']], ['Base', 'Tech'])
        self.assertNotIn('news_tokens', dump['tables'])
        self.assertNotIn('sessions', dump['tables'])
        # Restore into Bob's account: wrong password, then the real one.
        self.assertEqual(self.call('/api/account/import', {'backup': dump, 'password': 'nope', 'confirmed': True}, cookie='bob')[0], 400)
        self.assertEqual(self.call('/api/account/import', {'backup': {'format': 'other'}, 'password': 'secret-pass', 'confirmed': True}, cookie='bob')[0], 400)
        status, result = self.call('/api/account/import', {'backup': dump, 'password': 'secret-pass', 'confirmed': True}, cookie='bob')
        self.assertEqual((status, result['books']), (200, 2))
        books = server.paper_service.books(3)
        self.assertEqual([(b['name'], b['value']) for b in books], [('Base', 1000), ('Tech', 2000)])
        self.assertEqual(books[0]['key'], 3)
        tech_copy = books[1]['key']
        self.assertNotIn(tech_copy, (2, 3, tech))
        self.assertEqual(server.paper_service.portfolio(tech_copy)['positions'][0]['identifier'], 'NVDA')
        with server.db_connect() as db:
            self.assertEqual(db.execute('SELECT value FROM portfolio_snapshots WHERE user_id=3').fetchall()[0][0], 150)
            self.assertIn('FR0000120271', db.execute('SELECT csv_text FROM portfolios WHERE user_id=3').fetchone()[0])
            folders = {r['name']: r for r in db.execute('SELECT * FROM trading_folders WHERE user_id=3')}
            self.assertEqual(folders['IA']['parent_id'], folders['Tech']['id'])
            self.assertEqual(db.execute('SELECT parent_id FROM trading_order WHERE user_id=3').fetchone()[0], folders['IA']['id'])
            self.assertEqual(db.execute('SELECT COUNT(*) FROM trading_folders WHERE user_id=2').fetchone()[0], 2)  # source untouched
        # Re-importing a profile into itself replaces, never duplicates.
        self.call('/api/account/import', {'backup': dump, 'password': 'secret-pass', 'confirmed': True})
        self.assertEqual([b['name'] for b in server.paper_service.books(2)], ['Base', 'Tech'])
        with server.db_connect() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM paper_trades WHERE user_id IN (SELECT key FROM paper_books WHERE user_id=2)').fetchone()[0], 1)

    def test_suggestions_gather_envelopes_and_sectors(self):
        with server.db_connect() as db:
            db.execute("INSERT INTO portfolios VALUES(2,'ISIN;groups_name;total_share;PRU;sector\nFR0000120271;CTO Degiro;3;50;Neoclouds\nLIQUIDITY_EURO;CTO Degiro;10;1;\n','pf.csv',1)")
        self.call('/api/virtual/portfolios/create', {'name': 'A', 'initialCash': 1000})
        other = self.call('/api/virtual/portfolios/create', {'name': 'B', 'initialCash': 1000})[1]['portfolio']
        self.call('/api/virtual/envelope', {'portfolio': other, 'action': 'create', 'name': 'PEA Test'})
        self.call('/api/virtual/deposit', {'portfolio': other, 'group': 'PEA Test', 'amount': 50})
        self.call('/api/virtual/trade', {'portfolio': other, 'identifier': 'NVDA', 'side': 'buy', 'shares': 1, 'price': 10, 'group': 'PEA Test', 'sector': 'Semi-conducteurs'})
        status, data = self.call('/api/suggestions')
        self.assertEqual(status, 200)
        self.assertEqual(data['groups'], ['CTO Degiro', 'PEA Test'])
        self.assertEqual(data['sectors'], ['Neoclouds', 'Semi-conducteurs'])
        self.assertEqual(self.call('/api/suggestions', cookie='bob')[1], {'groups': [], 'sectors': []})

    def test_account_reset_erases_every_book(self):
        self.call('/api/virtual/portfolios/create', {'name': 'A', 'initialCash': 10})
        key = self.call('/api/virtual/portfolios/create', {'name': 'B', 'initialCash': 10})[1]['portfolio']
        self.assertEqual(self.call('/api/account/reset', {'password': 'secret-pass'})[0], 200)
        with server.db_connect() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM paper_accounts WHERE user_id IN (2,?)', (key,)).fetchone()[0], 0)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM paper_books WHERE user_id=2').fetchone()[0], 0)


if __name__ == '__main__':
    unittest.main()
