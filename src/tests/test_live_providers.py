import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class LiveProviderTests(unittest.TestCase):
    def setUp(self):
        server.LIVE_CACHE.clear()
        self.addCleanup(server.LIVE_CACHE.clear)

    def keys(self, alpaca=True):
        for name, value in (('ALPACA_KEY_ID', 'id' if alpaca else ''), ('ALPACA_SECRET', 'secret' if alpaca else '')):
            patcher = patch.object(server, name, value); patcher.start(); self.addCleanup(patcher.stop)

    def test_alpaca_parses_nanosecond_timestamps_and_sends_credentials(self):
        self.keys()
        payload = {'symbol': 'AAPL', 'trade': {'p': 345.31, 't': '2026-12-03T17:37:57.136534685Z'}}
        with patch.object(server, 'fetch_json', return_value=payload) as fetch:
            quote = server.alpaca_quote('AAPL')
        self.assertEqual(quote, {'price': 345.31, 'time': 1796319477})
        url, headers = fetch.call_args[0]
        self.assertIn('/stocks/AAPL/trades/latest?feed=iex', url)
        self.assertEqual(headers, {'APCA-API-KEY-ID': 'id', 'APCA-API-SECRET-KEY': 'secret'})

    def test_alpaca_class_shares_use_a_dot_and_foreign_symbols_are_skipped(self):
        self.keys()
        with patch.object(server, 'fetch_json', return_value={'trade': {'p': 1, 't': '2026-12-03T17:37:57Z'}}) as fetch:
            server.alpaca_quote('BRK-B')
            self.assertIn('/stocks/BRK.B/', fetch.call_args[0][0])
            fetch.reset_mock()
            for symbol in ('AIR.PA', 'PNG.V', 'BRK.B', '0P0000XO1E.F', 'EURUSD=X', '', None):
                self.assertIsNone(server.alpaca_quote(symbol))
            fetch.assert_not_called()

    def test_without_credentials_nothing_is_called(self):
        self.keys(alpaca=False)
        with patch.object(server, 'fetch_json') as fetch:
            self.assertIsNone(server.alpaca_quote('AAPL')); self.assertIsNone(server.live_us_quote('AAPL'))
        fetch.assert_not_called()

    def test_failures_and_misses_are_cached_so_yahoo_alone_serves_them(self):
        self.keys()
        with patch.object(server, 'alpaca_quote', return_value={'price': 1.0, 'time': 5}) as alpaca:
            self.assertEqual(server.live_us_quote('AAPL'), {'price': 1.0, 'time': 5, 'source': 'Alpaca'})
            server.live_us_quote('AAPL')
            alpaca.assert_called_once()
        for outcome in ({'return_value': None}, {'side_effect': RuntimeError('429')}):
            server.LIVE_CACHE.clear()
            with patch.object(server, 'alpaca_quote', **outcome) as alpaca:
                self.assertIsNone(server.live_us_quote('NOPE')); self.assertIsNone(server.live_us_quote('NOPE'))
                alpaca.assert_called_once()

    def test_only_a_strictly_fresher_us_trade_replaces_the_yahoo_price(self):
        self.keys()
        with patch.object(server, 'live_us_quote', return_value={'price': 12.5, 'time': 200, 'source': 'Alpaca'}):
            meta = {'currency': 'USD', 'regularMarketPrice': 10, 'regularMarketTime': 100}
            server.refresh_meta_price(meta, 'AAPL'); self.assertEqual((meta['regularMarketPrice'], meta['regularMarketTime']), (12.5, 200))
            meta = {'currency': 'USD', 'regularMarketPrice': 10, 'regularMarketTime': 300}
            server.refresh_meta_price(meta, 'AAPL'); self.assertEqual(meta['regularMarketPrice'], 10)
            meta = {'currency': 'EUR', 'regularMarketPrice': 10, 'regularMarketTime': 100}
            server.refresh_meta_price(meta, 'AAPL'); self.assertEqual(meta['regularMarketPrice'], 10)

    def test_env_file_is_loaded_without_overriding_real_variables(self):
        import os, tempfile
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / '.env'
            path.write_text("# comment\nFRN_TEST_A=one\nFRN_TEST_B='two'\nFRN_TEST_C = three\n", encoding='utf-8')
            with patch.dict(os.environ, {'FRN_TEST_A': 'kept'}):
                server.load_env_file(path)
                self.assertEqual((os.environ['FRN_TEST_A'], os.environ['FRN_TEST_B'], os.environ['FRN_TEST_C']), ('kept', 'two', 'three'))
                for key in ('FRN_TEST_B', 'FRN_TEST_C'): os.environ.pop(key)
            server.load_env_file(Path(folder) / 'missing')  # no file is fine


if __name__ == '__main__':
    unittest.main()
