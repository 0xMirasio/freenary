import unittest
from datetime import datetime, timezone
import test_paper
import server
from variations import market_variations, pack_market_history, holding_opened_at

def stamp(day):
    return int(datetime.fromisoformat(day+'T21:00:00+00:00').timestamp())

def history(current=162.85):
    return {'price':current,'asOf':stamp('2026-11-13')+1,'timezone':'America/New_York','bars':[[stamp(d),p] for d,p in [('2025-11-13',100),('2026-08-14',130),('2026-10-14',140),('2026-11-06',186.64),('2026-11-12',166.19),('2026-11-13',162.85)]]}

class VariationTests(unittest.TestCase):
    def test_weekend_last_session_not_purchase_value(self):
        result=market_variations(history(),44.20000001,.9068)
        self.assertAlmostEqual(result['1d']['amount'],(162.85-166.19)*44.20000001*.9068)
        self.assertAlmostEqual(result['7d']['percent'],(162.85/186.64-1)*100)
        self.assertEqual(result,market_variations(history(),44.20000001,.9068))
    def test_six_windows_and_native_percent(self):
        result=market_variations(history(),2,.9,stamp('2026-11-07')*1000)
        for key,price in [('1d',166.19),('7d',186.64),('1m',140),('3m',130),('1y',100),('all',186.64)]:
            self.assertAlmostEqual(result[key]['amount'],(162.85-price)*1.8)
            self.assertAlmostEqual(result[key]['percent'],(162.85/price-1)*100)
    def test_flat_market_quantity_changes_do_not_create_gains(self):
        h=history(166.19)
        for qty in (1,1000):self.assertEqual(market_variations(h,qty,.9)['1d']['amount'],0)
    def test_missing_prices_and_range_start_are_not_previous_close(self):
        packed=pack_market_history({'meta':{'regularMarketPrice':100,'regularMarketTime':stamp('2026-11-13'),'chartPreviousClose':10}})
        self.assertIsNone(market_variations(packed,10,1)['1d']['amount'])
        self.assertIsNone(market_variations(None,10,1)['7d']['amount'])
        self.assertEqual(market_variations(None,10,1,cash=True)['7d']['amount'],0)
        self.assertEqual(market_variations(history(),10,1,stamp('2026-11-15')*1000)['all']['amount'],0)
    def test_reopened_holding_uses_new_start(self):
        trades=[{'side':'buy','shares':2,'recorded_at':1},{'side':'sell','shares':2,'recorded_at':2},{'side':'buy','shares':1,'recorded_at':3}]
        self.assertEqual(holding_opened_at(trades,{'shares':1},0),3)

class VirtualVariationTests(unittest.TestCase):
    setUp=test_paper.PaperTests.setUp
    def test_buys_edits_and_graph_reset_do_not_become_market_returns(self):
        self.paper.create(2,10000)
        self.paper.quote=lambda _: {'priceEur':162.85*.9,'currency':'USD','originalPrice':162.85,'fxRate':.9,'identifier':'TEST','marketHistory':history()}
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':2,'price':100})
        p=self.paper.portfolio(2,True)
        self.assertAlmostEqual(p['positions'][0]['variations']['1d']['amount'],(162.85-166.19)*2*.9)
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':3,'price':1})
        p=self.paper.portfolio(2,True)
        self.assertAlmostEqual(p['positions'][0]['variations']['1d']['amount'],(162.85-166.19)*5*.9)
        self.paper.edit_position(2,{'identifier':'TEST','shares':5,'pru':999})
        before=self.paper.portfolio(2,True)
        self.paper.reset_graph(2)
        after=self.paper.portfolio(2)
        self.assertEqual(after['positions'],before['positions'])
        self.assertEqual(after['trades'],before['trades'])
        with server.db_connect() as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM paper_market_history').fetchone()[0],1)
        self.paper.reset_simulation(2,1000)
        with server.db_connect() as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM paper_market_history').fetchone()[0],0)
