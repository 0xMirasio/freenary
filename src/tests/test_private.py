"""Private ISINs: named by the user, never quoted, priced by hand in EUR."""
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
import private_assets


def forbidden(*args, **kwargs):
    raise AssertionError('a private ISIN must never be looked up online')


class PrivateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        for name, value in (('quote', forbidden), ('usd_rate', None)):
            patcher = patch.object(server.paper_service, name, value); patcher.start(); self.addCleanup(patcher.stop)
        for name in ('chart', 'yahoo_search', 'ensure_icon'):
            patcher = patch.object(server, name, forbidden); patcher.start(); self.addCleanup(patcher.stop)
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

    def buy_real(self, name='Fidelity World Fund', shares=10, price=50, **extra):
        server.real_trade(2, {'private': True, 'name': name, 'group': 'PEG', 'side': 'buy', 'shares': shares, 'price': price, 'currency': 'EUR', **extra})

    def real_setup(self):
        server.real_envelope(2, {'action': 'create', 'name': 'PEG'})
        server.real_deposit(2, {'group': 'PEG', 'amount': 1000})

    def test_identifier_is_generated_from_the_name(self):
        with server.db_connect() as db:
            a = private_assets.ensure(db, 2, 'Fidelity Funds - World Fund A-ACC-EURO', 90)
            self.assertEqual(a, 'PRIV-FIDELITY-FUNDS-WORLD-FUND-A-ACC-EUR')  # shortened to 40 characters
            self.assertEqual(private_assets.ensure(db, 2, '  fidelity funds - world fund a-acc-euro ', 1), a)  # same name, same ISIN
            second = private_assets.ensure(db, 2, 'Fidelity Funds, World Fund A ACC EURO', 1)  # same slug, another name
            self.assertNotEqual(second, a)
            self.assertLessEqual(len(second), 40)
            self.assertFalse(second.endswith('-') or ' ' in second)
            self.assertLessEqual(len(private_assets.ensure(db, 2, 'x' * 60, 1)), 40)
            self.assertEqual(private_assets.ensure(db, 3, 'Fidelity Funds - World Fund A-ACC-EURO', 1), a)  # per user

    def test_real_purchase_is_valued_with_the_typed_price_and_never_quoted(self):
        self.real_setup()
        self.buy_real()
        view = server.real_view(2, True)
        asset = next(a for a in view['assets'] if a['isPrivate'])
        self.assertEqual((asset['name'], asset['price'], asset['value'], asset['cost'], asset['group']), ('Fidelity World Fund', 50, 500, 500, 'PEG'))
        self.assertEqual((view['liveCount'], view['trackedCount']), (0, 0))  # not counted among the tracked quotes
        self.assertAlmostEqual(next(e for e in view['envelopes'] if e['name'] == 'PEG')['cash'], 500)
        # A second purchase keeps the price typed by hand and averages the cost.
        server.real_deposit(2, {'group': 'PEG', 'amount': 1000})
        self.buy_real(shares=10, price=60)
        asset = next(a for a in server.real_view(2, True)['assets'] if a['isPrivate'])
        self.assertEqual((asset['shares'], asset['price'], asset['pruEur']), (20, 50, 55))

    def test_changing_the_price_revalues_and_is_recorded_in_the_history(self):
        self.real_setup(); self.buy_real()
        server.real_view(2, True)
        with server.db_connect() as db:
            before = db.execute('SELECT COUNT(*) FROM portfolio_snapshots WHERE user_id=2').fetchone()[0]
        status, overview = self.call('/api/private/price', {'identifier': 'PRIV-FIDELITY-WORLD-FUND', 'price': 56.5})
        self.assertEqual(status, 200)
        self.assertEqual((overview['assets'][0]['price'], overview['assets'][0]['realLines']), (56.5, 1))
        view = server.real_view(2, False)
        self.assertEqual(next(a for a in view['assets'] if a['isPrivate'])['value'], 565)
        with server.db_connect() as db:
            self.assertGreater(db.execute('SELECT COUNT(*) FROM portfolio_snapshots WHERE user_id=2').fetchone()[0], before)
            self.assertEqual(db.execute('SELECT value FROM portfolio_snapshots WHERE user_id=2 ORDER BY recorded_at DESC').fetchone()[0], 565 + 500)
        self.assertEqual(self.call('/api/private/price', {'identifier': 'PRIV-FIDELITY-WORLD-FUND', 'price': -1})[0], 400)
        self.assertEqual(self.call('/api/private/price', {'identifier': 'PRIV-FIDELITY-WORLD-FUND', 'price': 60}, cookie='bob')[0], 400)  # not his

    def test_virtual_private_position(self):
        book = server.paper_service.create_book(2, 'Test', 1000)
        status, _ = self.call('/api/virtual/trade', {'portfolio': book, 'private': True, 'name': 'Naval Group', 'group': 'Virtuel', 'side': 'buy', 'shares': 4, 'price': 100, 'currency': 'EUR'})
        self.assertEqual(status, 200)
        data = self.call(f'/api/virtual?portfolio={book}')[1]
        position = data['positions'][0]
        self.assertEqual((position['identifier'], position['isPrivate'], position['price'], position['value'], position['quoteAvailable']), ('PRIV-NAVAL-GROUP', True, 100, 400, True))
        self.call('/api/private/price', {'identifier': 'PRIV-NAVAL-GROUP', 'price': 120})
        data = self.call(f'/api/virtual?portfolio={book}')[1]
        self.assertEqual((data['positions'][0]['value'], data['value']), (480, 1080))
        with server.db_connect() as db:
            self.assertEqual(db.execute('SELECT value FROM paper_snapshots WHERE user_id=? ORDER BY recorded_at DESC', (book,)).fetchone()[0], 1080)

    def test_rules(self):
        book = server.paper_service.create_book(2, 'Test', 1000)
        trade = lambda **extra: self.call('/api/virtual/trade', {'portfolio': book, 'private': True, 'name': 'Fonds X', 'group': 'Virtuel', 'side': 'buy', 'shares': 1, 'price': 10, 'currency': 'EUR', **extra})
        self.assertEqual(trade(currency='USD', fxRate=0.9)[0], 400)        # euros only
        self.assertEqual(trade(side='sell')[0], 400)                         # cannot sell what does not exist
        self.assertEqual(trade(name='  ')[0], 400)
        self.assertEqual(trade(price=0)[0], 400)
        self.assertEqual(self.call('/api/private')[1]['assets'], [])         # nothing was created by the refused ones
        self.assertEqual(trade()[0], 200)
        self.assertEqual(trade(shares=2, price=11)[0], 200)                  # same name: same ISIN
        self.assertEqual(len(self.call('/api/private')[1]['assets']), 1)
        # Held: it cannot be deleted; once sold it can.
        self.assertEqual(self.call('/api/private/delete', {'identifier': 'PRIV-FONDS-X'})[0], 400)
        self.assertEqual(trade(side='sell', shares=3, price=12)[0], 200)
        status, overview = self.call('/api/private/delete', {'identifier': 'PRIV-FONDS-X'})
        self.assertEqual((status, overview['assets']), (200, []))

    def test_not_in_tradingview_and_in_the_backup(self):
        self.real_setup(); self.buy_real()
        self.assertEqual([i['identifier'] for i in server.tradingview_instruments(2)], [])
        with server.db_connect() as db:
            dump = backup.export_profile(db, 2)
        self.assertIn('private_assets', dump['tables'])
        with server.db_connect() as db:
            db.execute('BEGIN IMMEDIATE')
            backup.import_profile(db, 3, json.loads(json.dumps(dump)), server.account_service._erase)
        self.assertEqual(self.call('/api/private', cookie='bob')[1]['assets'][0]['name'], 'Fidelity World Fund')


if __name__ == '__main__':
    unittest.main()
