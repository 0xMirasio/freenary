import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server
import trading

CSV = "ISIN;groups_name;total_share;PRU;name\nUS0000000001;CTO;10;100$;Acme\nFR0000000002;PEA;4;50;Beta\nLIQUIDITY_EURO;CTO;20;NONE;Liquidités\n"


class RealLiquidityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        server.init_state()
        with server.db_connect() as db:
            db.execute("INSERT INTO users(id,name,email,salt,password_hash,created_at) VALUES(2,'u','u@example.com',X'00',X'00',1)")
        server.save_import(2, CSV, 'a.csv')

    def lines(self):
        rows, _ = server.parse_csv_text(server.source_for(2).read_text(encoding='utf-8'))
        return {(r['identifier'], r['group']): float(r['shares']) for r in rows}

    def sell(self, **extra):
        server.real_trade(2, {'identifier': 'US0000000001', 'group': 'CTO', 'side': 'sell', 'confirmed': True, **extra})

    def test_sale_in_dollars_credits_dollar_liquidity_of_the_envelope(self):
        self.sell(shares=4, price=150, currency='USD', fxRate=.9)
        lines = self.lines()
        self.assertEqual(lines[('US0000000001', 'CTO')], 6)
        self.assertEqual(lines[('LIQUIDITY_USD', 'CTO')], 600)
        self.assertEqual(lines[('LIQUIDITY_EURO', 'CTO')], 20)

    def test_sale_in_euros_adds_to_the_existing_euro_line(self):
        self.sell(shares=10, price=12, currency='EUR')
        self.assertEqual(self.lines()[('LIQUIDITY_EURO', 'CTO')], 140)

    def test_liquidity_can_be_overwritten_created_and_removed(self):
        server.set_real_cash(2, {'group': 'PEA', 'currency': 'USD', 'amount': '42,5'})
        server.set_real_cash(2, {'group': 'CTO', 'currency': 'EUR', 'amount': 0})
        lines = self.lines()
        self.assertEqual(lines[('LIQUIDITY_USD', 'PEA')], 42.5)
        self.assertNotIn(('LIQUIDITY_EURO', 'CTO'), lines)
        for bad in ({'group': '', 'currency': 'EUR', 'amount': 1}, {'group': 'PEA', 'currency': 'GBP', 'amount': 1}, {'group': 'PEA', 'currency': 'EUR', 'amount': -1}):
            with self.assertRaises(ValueError): server.set_real_cash(2, bad)

    def test_dollar_liquidity_is_valued_in_euros_with_no_gain_or_loss(self):
        row = server.clean_row({'isin': 'LIQUIDITY_USD', 'groups_name': 'CTO', 'total_share': '100', 'pru': 'NONE'})
        item = server.fetch_asset_market((row, 0))
        asset = server.finish_asset(item, {'EUR': 1.0, 'USD': .9})
        self.assertTrue(asset['isCash'])
        self.assertEqual((asset['currency'], asset['value'], asset['cost'], asset['totalReturn']), ('USD', 90.0, 90.0, 0.0))
        self.assertIsNone(item['issue'])


class VirtualEnrichmentTests(unittest.TestCase):
    def test_sector_and_declared_dividend_are_added_without_network(self):
        data = {'account': {'usd_rate': .9}, 'positions': [
            {'identifier': 'MSFT', 'name': 'Microsoft Nasdaq tech', 'quoteSymbol': 'MSFT', 'quoteCurrency': 'USD', 'quoteFx': .8},
            {'identifier': 'NODIV', 'name': 'Plain', 'quoteCurrency': 'EUR'}]}
        event = {'date': '2030-01-01', 'amount': 2.0, 'currency': 'USD', 'source': 'CSV', 'sourceUrl': None}
        with patch.object(server, 'future_dividend', side_effect=lambda ident, *_: event if ident == 'MSFT' else None):
            result = server.enrich_virtual(data)
        first, second = result['positions']
        self.assertEqual(first['sector'], 'Technologie')
        self.assertAlmostEqual(first['upcomingDividends'][0]['amountPerShare'], 1.6)  # converted at the quote's own rate
        self.assertEqual((second['sector'], second['upcomingDividends']), ('Actions générales', []))


class LiveQuoteTests(unittest.TestCase):
    def bars(self):
        return [[1000, 10, 11, 9, 10.5, 5, None], [4600, 10.5, 11, 10, 10.8, 5, None]]

    def test_fresher_quote_updates_price_and_the_running_bar(self):
        bars, meta = self.bars(), {'price': 10.8, 'asOf': 4700}
        trading.apply_live_quote(bars, meta, {'price': 11.4, 'time': 5000})
        self.assertEqual((meta['price'], meta['asOf'], bars[-1][4], bars[-1][2]), (11.4, 5000, 11.4, 11.4))

    def test_stale_or_invalid_quotes_are_ignored(self):
        for quote in (None, {'price': 11, 'time': 4700}, {'price': 0, 'time': 9000}, {'price': 'x', 'time': 9000}, {'price': 11, 'time': 9000.5}):
            bars, meta = self.bars(), {'price': 10.8, 'asOf': 4700}
            trading.apply_live_quote(bars, meta, quote)
            self.assertEqual((meta['price'], bars[-1][4]), (10.8, 10.8))

    def test_market_is_live_when_a_bar_is_recent(self):
        self.assertTrue(trading.market_is_live(self.bars(), 4600 + 3600))
        self.assertFalse(trading.market_is_live(self.bars(), 4600 + 3 * 3600))
        self.assertFalse(trading.market_is_live([], 10))

    def test_finnhub_is_limited_to_us_tickers_and_needs_a_key(self):
        with patch.object(server, 'FINNHUB_KEY', ''):
            self.assertIsNone(server.finnhub_quote('AAPL'))
        with patch.object(server, 'FINNHUB_KEY', 'k'), patch.object(server, 'fetch_json', return_value={'c': 190.5, 't': 1700000000}) as fetch:
            self.assertIsNone(server.finnhub_quote('AIR.PA'))
            fetch.assert_not_called()
            self.assertEqual(server.finnhub_quote('AAPL'), {'price': 190.5, 'time': 1700000000})
            self.assertIn('symbol=AAPL', fetch.call_args[0][0])
        with patch.object(server, 'FINNHUB_KEY', 'k'), patch.object(server, 'fetch_json', return_value={'c': 0, 't': 0}):
            self.assertIsNone(server.finnhub_quote('AAPL'))


if __name__ == '__main__':
    unittest.main()
