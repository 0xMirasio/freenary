"""Deleting a line typed by mistake, and resolving a bare ticker to that ticker."""
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class DeleteLineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        for name, value in (('quote', lambda _: None), ('usd_rate', None)):
            patcher = patch.object(server.paper_service, name, value); patcher.start(); self.addCleanup(patcher.stop)
        server.init_state()
        with server.db_connect() as db:
            db.execute("INSERT INTO users VALUES(2,'a','a@x.fr',X'00',X'00',1)")

    def rows(self):
        return {(r['identifier'], r['group']): float(r['shares']) for r in server.parse_csv_text(server.source_for(2).read_text(encoding='utf-8'))[0]}

    def setup_line(self, identifier='LQQ'):
        server.real_envelope(2, {'action': 'create', 'name': 'PEA'})
        server.real_deposit(2, {'group': 'PEA', 'amount': 1000})
        server.real_trade(2, {'identifier': identifier, 'group': 'PEA', 'side': 'buy', 'shares': 50, 'price': 10})

    def point(self, when, total, line):
        with server.db_connect() as db:
            db.execute('INSERT INTO portfolio_snapshots VALUES(2,?,?)', (when, total))
            db.execute("INSERT INTO asset_snapshots VALUES(2,'PEA|LQQ',?,?)", (when, line))

    def total(self, when):
        with server.db_connect() as db:
            return db.execute('SELECT value FROM portfolio_snapshots WHERE recorded_at=?', (when,)).fetchone()[0]

    def test_line_typed_today_is_erased_without_giving_cash_back(self):
        self.setup_line()
        now = int(time.time() * 1000) + 1000
        self.point(now, 90500, 90000)
        with self.assertRaises(ValueError):
            server.delete_real_line(2, {'identifier': 'LQQ', 'group': 'PEA'})  # not confirmed
        server.delete_real_line(2, {'identifier': 'LQQ', 'group': 'PEA', 'confirmed': True})
        self.assertEqual(self.rows(), {('LIQUIDITY_EURO', 'PEA'): 500})  # the cash spent stays spent
        self.assertEqual(self.total(now), 500)
        with server.db_connect() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM asset_snapshots WHERE asset_key='PEA|LQQ'").fetchone()[0], 0)
            self.assertEqual(db.execute('SELECT count(*) FROM real_trades').fetchone()[0], 0)

    def test_older_line_keeps_its_journal_and_history(self):
        self.setup_line()
        yesterday = int(time.time() * 1000) - 2 * 86_400_000
        self.point(yesterday, 1000, 500)
        server.delete_real_line(2, {'identifier': 'LQQ', 'group': 'PEA', 'confirmed': True})
        self.assertNotIn(('LQQ', 'PEA'), self.rows())
        self.assertEqual(self.total(yesterday), 1000)
        with server.db_connect() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM real_trades').fetchone()[0], 1)

    def test_virtual_line(self):
        book = server.paper_service.create_book(2, 'V', 1000)
        server.paper_service.trade(book, {'identifier': 'LQQ', 'side': 'buy', 'shares': 10, 'price': 20})
        server.paper_service.delete_position(book, {'identifier': 'LQQ', 'group': 'Virtuel'})
        data = server.paper_service.portfolio(book, False, fetch=False)
        self.assertEqual((data['positions'], data['trades'], data['account']['cash'], data['value']), ([], [], 800, 800))
        self.assertTrue(all(point['value'] in (800, 1000) for point in data['series']))

    def test_bare_ticker_resolves_to_that_ticker(self):
        hits = [{'symbol': 'LQQ3.L'}, {'symbol': 'LQQ.PA'}, {'symbol': 'LQQS.L'}]
        with patch.object(server, 'yahoo_search', return_value=hits), patch.dict(server.RESOLUTION_CACHE, clear=True):
            self.assertEqual(server.resolve_asset(server.clean_row({'identifier': 'LQQ'}))['symbol'], 'LQQ.PA')


if __name__ == '__main__':
    unittest.main()
