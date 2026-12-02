import unittest
from unittest.mock import patch
import test_paper
import server


class NativePruTests(unittest.TestCase):
    setUp = test_paper.PaperTests.setUp

    def quote(self, rate=.7):
        return {'identifier':'TEST','name':'Provider label','currency':'USD','originalPrice':300,'priceEur':300*rate,'fxRate':rate}

    def test_native_usd_pru_uses_original_buys_and_stays_fixed_when_fx_changes(self):
        self.paper.create(2,2000)
        for price,rate in ((100,.9),(200,.8)):
            self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':2,'price':price,'currency':'USD','fxRate':rate})
        self.paper.quote=lambda _:self.quote(.7)
        p=self.paper.portfolio(2,True)['positions'][0]
        self.assertEqual(p['pru'],125)
        self.assertEqual(p['pruQuote'],150)
        self.assertFalse(p['pruQuoteConverted'])
        self.paper.quote=lambda _:self.quote(.6)
        self.assertEqual(self.paper.portfolio(2,True)['positions'][0]['pruQuote'],150)
        self.paper.trade(2,{'identifier':'TEST','side':'sell','shares':1,'price':300,'currency':'USD','fxRate':.6})
        self.assertEqual(self.paper.portfolio(2)['positions'][0]['pruQuote'],150)

    def test_usd_pru_correction_preserves_euro_cost_when_value_is_unchanged(self):
        self.paper.create(2,1000)
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':2,'price':100,'currency':'USD','fxRate':.9})
        self.paper.quote=lambda _:self.quote(.7)
        p=self.paper.portfolio(2)['positions'][0]
        self.paper.edit_position(2,{'identifier':'TEST','shares':2,'pru':p['pruQuote'],'currency':'USD','fxRate':p['pru']/p['pruQuote']})
        after=self.paper.portfolio(2)
        self.assertEqual(after['positions'][0]['cost'],180)
        self.assertEqual(after['positions'][0]['pruQuote'],100)
        self.assertEqual(after['trades'][0]['currency'],'USD')
        self.assertEqual(after['trades'][0]['original_price'],100)
        self.assertEqual(after['account']['cash'],820)

    def test_unknown_original_currency_is_shown_as_current_fx_equivalent(self):
        self.paper.create(2,1000)
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':1,'price':100})
        self.paper.quote=lambda _:self.quote(.8)
        p=self.paper.portfolio(2)['positions'][0]
        self.assertEqual(p['pruQuote'],125)
        self.assertTrue(p['pruQuoteConverted'])

    def test_real_pru_is_displayed_in_quote_currency_without_changing_csv_cost(self):
        row=server.clean_row({'ISIN':'TEST','groups_name':'CTO','total_share':'1','PRU':'100€'})
        item={'row':row,'index':0,'resolved':{'symbol':'TEST','name':'Test','sector':'User sector'},'market':{'meta':{'currency':'USD','regularMarketPrice':150}},'fallback':None,'fallbackCurrency':'EUR','issue':None,'futureDividend':None}
        with patch.object(server,'ensure_icon',return_value=False):
            asset=server.finish_asset(item,{'EUR':1,'USD':.8})
        self.assertEqual(asset['pruQuote'],125)
        self.assertEqual(asset['pruQuoteCurrency'],'USD')
        self.assertEqual(asset['pruEur'],100)
        self.assertEqual(asset['cost'],100)
        self.assertEqual(row['pru'],'100€')


class LabelPreservationTests(unittest.TestCase):
    setUp = test_paper.PaperTests.setUp

    def test_csv_sector_and_name_always_override_cached_provider_metadata(self):
        provider={'symbol':'TEST','longname':'Provider company','sector':'Communication Services'}
        bare=server.clean_row({'ISIN':'TEST'})
        user=server.clean_row({'ISIN':'TEST','name':'Neocompute','Sector':'Neocloud'})
        with patch.object(server,'RESOLUTION_CACHE',{}),patch.object(server,'yahoo_search',return_value=[provider]):
            self.assertEqual(server.resolve_asset(bare)['sector'],'Communication Services')
            self.assertEqual(server.resolve_asset(user)['name'],'Neocompute')
            self.assertEqual(server.resolve_asset(user)['sector'],'Neocloud')
            different=server.clean_row({'ISIN':'TEST','name':'My other label','Sector':'My sector'})
            self.assertEqual(server.resolve_asset(different)['sector'],'My sector')
            self.assertEqual(server.resolve_asset(bare)['name'],'Provider company')
            self.assertEqual(server.resolve_asset(bare)['sector'],'Communication Services')
        self.assertEqual(user['name'],'Neocompute')
        self.assertEqual(user['sector'],'Neocloud')

    def test_quote_refresh_and_additional_buy_preserve_position_name(self):
        self.paper.create(2,1000)
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':1,'price':100,'name':'Neocompute'})
        self.paper.quote=lambda _: {'name':'Communication Services','priceEur':120}
        self.assertEqual(self.paper.portfolio(2,True)['positions'][0]['name'],'Neocompute')
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':1,'price':100,'name':'Communication Services'})
        self.assertEqual(self.paper.portfolio(2)['positions'][0]['name'],'Neocompute')
        with server.db_connect() as db:
            self.assertEqual(db.execute('SELECT name FROM paper_positions WHERE user_id=2').fetchone()[0],'Neocompute')
            long_name='Neocompute '+('mon libellé ' * 20)
            db.execute('UPDATE paper_positions SET name=? WHERE user_id=2',(long_name,))
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':1,'price':100,'name':'Provider label'})
        self.assertEqual(self.paper.portfolio(2)['positions'][0]['name'],long_name)
