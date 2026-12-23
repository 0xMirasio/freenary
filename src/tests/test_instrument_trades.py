"""TradingView markers: every virtual portfolio, and the ISIN and the ticker of one share."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class InstrumentTradeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        symbols = {'US67066G1040': 'NVDA', 'NVDA': 'NVDA', 'AMD': 'AMD'}
        for name, value in (('resolve_asset', lambda row: {'symbol': symbols.get(row['identifier'], row['identifier']), 'name': row['identifier'], 'sector': ''}),
                            ('build_portfolio', lambda uid, force=False: {'assets': []})):
            patcher = patch.object(server, name, value); patcher.start(); self.addCleanup(patcher.stop)
        for name, value in (('quote', lambda _: None), ('usd_rate', None)):
            patcher = patch.object(server.paper_service, name, value); patcher.start(); self.addCleanup(patcher.stop)
        server.init_state()
        with server.db_connect() as db:
            db.execute("INSERT INTO users VALUES(2,'a','a@x.fr',X'00',X'00',1)")
            db.execute("INSERT INTO real_trades(user_id,identifier,name,group_name,side,shares,price,currency,original_price,fx_rate,recorded_at) "
                       "VALUES(2,'US67066G1040','NVIDIA','CTO','buy',6,170,'USD',200,0.85,1000000)")
        first = server.paper_service.create_book(2, 'A', 10000)
        second = server.paper_service.create_book(2, 'B', 10000)
        for key, identifier in ((first, 'NVDA'), (second, 'NVDA'), (second, 'AMD')):
            server.paper_service.trade(key, {'identifier': identifier, 'side': 'buy', 'shares': 1, 'price': 100})

    def test_isin_ticker_and_every_virtual_portfolio(self):
        for asked in ('NVDA', 'US67066G1040'):
            trades = server.trading_transactions(2, asked)['transactions']
            self.assertEqual(sorted((t['source'], t['shares']) for t in trades), [('real', 6), ('virtual', 1), ('virtual', 1)])
        self.assertEqual(len(server.trading_transactions(2, 'AMD')['transactions']), 1)
        named = sorted(t['portfolio'] for t in server.trading_transactions(2, 'NVDA')['transactions'] if t['source'] == 'virtual')
        self.assertEqual(named, ['A', 'B'])  # the popup says which virtual portfolio bought
        cost = next(c for c in server.trading_transactions(2, 'NVDA')['pru'] if c['source'] == 'virtual')
        self.assertEqual(cost['shares'], 2)  # both virtual portfolios


if __name__ == '__main__':
    unittest.main()
