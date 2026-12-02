import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class TransactionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        server.init_state()
        with server.db_connect() as db:
            for uid in (2, 3):
                db.execute("INSERT INTO users(id,name,email,salt,password_hash,created_at) VALUES(?,?,?,X'00',X'00',1)", (uid, f'u{uid}', f'u{uid}@example.com'))
            rows = [(2, 'AAPL', 'Apple', 'PEA', 'buy', 2, 180.0, 'USD', 200.0, 0.9, 1_700_000_000_000),
                    (2, 'AAPL', 'Apple', 'PEA', 'sell', 1, 190.0, 'USD', 210.0, 0.9, 1_700_100_000_000),
                    (2, 'AAPL', 'Apple', 'PEA', 'edit', 1, 190.0, 'USD', 210.0, 0.9, 1_700_200_000_000),
                    (3, 'AAPL', 'Apple', 'PEA', 'buy', 9, 1.0, 'EUR', 1.0, 1, 1_700_000_000_000)]
            db.executemany("INSERT INTO real_trades(user_id,identifier,name,group_name,side,shares,price,currency,original_price,fx_rate,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)", rows)
            db.execute("INSERT INTO paper_trades(user_id,identifier,side,shares,price,recorded_at,group_name,currency,original_price,fx_rate) VALUES(2,'AAPL','buy',3,90,1700300000000,'Virtuel','USD',100,0.9)")
        patcher = patch.object(server, 'build_portfolio', return_value={'assets': [
            {'id': 'AAPL', 'shares': 2, 'pruQuote': 200.0, 'pruQuoteCurrency': 'USD', 'isCash': False},
            {'id': 'AAPL', 'shares': 2, 'pruQuote': 100.0, 'pruQuoteCurrency': 'USD', 'isCash': False},
            {'id': 'LIQUIDITY_EURO', 'shares': 5, 'pruQuote': None, 'pruQuoteCurrency': 'EUR', 'isCash': True}]})
        patcher.start(); self.addCleanup(patcher.stop)
        patcher = patch.object(server.paper_service, 'portfolio', return_value={'positions': [
            {'identifier': 'AAPL', 'shares': 3, 'pruQuote': 100.0, 'pruQuoteCurrency': 'USD'}]})
        patcher.start(); self.addCleanup(patcher.stop)

    def test_transactions_and_average_cost(self):
        result = server.trading_transactions(2, 'aapl')
        sides = [(t['source'], t['side'], t['time'], t['price'], t['currency'], t['shares']) for t in result['transactions']]
        self.assertEqual(sides, [('real', 'buy', 1_700_000_000, 200.0, 'USD', 2), ('real', 'sell', 1_700_100_000, 210.0, 'USD', 1),
                                 ('virtual', 'buy', 1_700_300_000, 100.0, 'USD', 3)])
        self.assertEqual(result['pru'], [{'source': 'real', 'price': 150.0, 'currency': 'USD', 'shares': 4},
                                         {'source': 'virtual', 'price': 100.0, 'currency': 'USD', 'shares': 3}])
        self.assertEqual(server.trading_transactions(3, 'AAPL')['transactions'][0]['shares'], 9)
        with self.assertRaises(ValueError):
            server.trading_transactions(2, 'not valid!')


if __name__ == '__main__':
    unittest.main()
