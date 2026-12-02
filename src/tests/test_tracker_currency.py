import unittest
from unittest.mock import patch
import test_paper
import server
from paper import PaperService


class TrackerCurrencyTests(unittest.TestCase):
    setUp = test_paper.PaperTests.setUp

    def test_isin_quote_uses_market_currency_not_identifier_prefix(self):
        with patch.object(server,'resolve_asset',return_value={'symbol':'TRACKER','name':'Tracker'}),patch.object(server,'chart',side_effect=[{'meta':{'currency':'USD','regularMarketPrice':150}},{'meta':{'regularMarketPrice':.9}}]):
            quote=server.paper_quote('IE0000000000')
        self.assertEqual(quote['currency'],'USD')
        self.assertEqual(quote['originalPrice'],150)
        self.assertEqual(quote['priceEur'],135)
        with patch.object(server,'resolve_asset',return_value={'symbol':'TRACKER.PA','name':'Tracker'}),patch.object(server,'chart',return_value={'meta':{'currency':'EUR','regularMarketPrice':75}}):
            quote=server.paper_quote('US0000000000')
        self.assertEqual(quote['currency'],'EUR')
        self.assertEqual(quote['originalPrice'],75)
        self.assertEqual(quote['priceEur'],75)

    def test_native_quote_survives_cached_reads_and_offline_refresh(self):
        self.paper.create(2,1000)
        self.paper.trade(2,{'identifier':'IE0000000000','side':'buy','shares':2,'price':100})
        self.paper.quote=lambda _: {'identifier':'TRACKER','name':'Tracker','priceEur':135,'currency':'USD','originalPrice':150,'fxRate':.9}
        p=self.paper.portfolio(2,True)
        self.assertEqual(p['positions'][0]['quoteCurrency'],'USD')
        self.assertEqual(p['positions'][0]['quotePrice'],150)
        self.assertEqual(p['positions'][0]['quoteSymbol'],'TRACKER')
        def offline(_):raise RuntimeError('offline')
        service=PaperService(server.db_connect,offline)
        cached=service.portfolio(2)
        self.assertEqual(cached['positions'][0]['quoteCurrency'],'USD')
        self.assertEqual(cached['positions'][0]['quotePrice'],150)
        stale=service.portfolio(2,True)
        self.assertFalse(stale['positions'][0]['quoteAvailable'])
        self.assertEqual(stale['positions'][0]['quotePrice'],150)
        self.assertEqual(stale['positions'][0]['price'],135)
        self.paper.reset_simulation(2,2000)
        with server.db_connect() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM paper_quotes WHERE user_id=2').fetchone()[0],0)

    def test_existing_recent_positions_fetch_missing_native_metadata(self):
        self.paper.create(2,1000)
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':1,'price':100})
        with server.db_connect() as db:
            db.execute('UPDATE paper_positions SET quoted_at=? WHERE user_id=2',(int(server.time.time()*1000),))
        self.paper.quote=lambda _: {'identifier':'TEST','name':'Tracker','priceEur':135,'currency':'USD','originalPrice':150,'fxRate':.9}
        p=self.paper.portfolio(2)
        self.assertEqual(p['positions'][0]['quoteCurrency'],'USD')
        self.assertEqual(p['positions'][0]['quotePrice'],150)
