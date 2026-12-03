import unittest
from unittest.mock import patch
import test_paper
import server


class CurrencyTests(unittest.TestCase):
    setUp = test_paper.PaperTests.setUp

    def test_usd_and_eur_orders_share_euro_cost_basis_and_cash(self):
        self.paper.create(2,1000)
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':2,'price':100,'currency':'USD','fxRate':.9})
        p=self.paper.portfolio(2)
        self.assertEqual(p['account']['cash'],820)
        self.assertEqual(p['positions'][0]['cost'],180)
        self.assertEqual(p['positions'][0]['pru'],90)
        self.assertEqual(p['trades'][0]['currency'],'USD')
        self.assertEqual(p['trades'][0]['original_price'],100)
        self.assertEqual(p['trades'][0]['price'],90)
        self.assertEqual(p['trades'][0]['fx_rate'],.9)
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':1,'price':120,'currency':'EUR','fxRate':999})
        p=self.paper.portfolio(2)
        self.assertEqual(p['account']['cash'],700)
        self.assertEqual(p['positions'][0]['cost'],300)
        self.assertEqual(p['positions'][0]['pru'],100)
        self.paper.trade(2,{'identifier':'TEST','side':'sell','shares':1,'price':200,'currency':'USD','fxRate':.8})
        p=self.paper.portfolio(2)
        self.assertEqual(p['account']['cash'],700)
        self.assertEqual(p['account']['cash_usd'],200)  # a dollar sale stays in dollar liquidity
        self.assertEqual(p['positions'][0]['cost'],200)
        self.assertEqual(p['trades'][0]['price'],160)

    def test_missing_invalid_rates_and_unsupported_currency_do_not_change_account(self):
        self.paper.create(2,1000)
        for rate in (None,0,-1,'nan','inf'):
            with self.assertRaises(ValueError):
                self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':1,'price':100,'currency':'USD','fxRate':rate})
        with self.assertRaises(ValueError):
            self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':1,'price':100,'currency':'GBP'})
        self.assertEqual(self.paper.portfolio(2)['account']['cash'],1000)
        self.assertEqual(self.paper.portfolio(2)['trades'],[])

    def test_usd_cash_check_uses_converted_amount(self):
        self.paper.create(2,100)
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':1,'price':110,'currency':'USD','fxRate':.9})
        self.assertEqual(self.paper.portfolio(2)['account']['cash'],1)
        with self.assertRaises(ValueError):
            self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':1,'price':1,'currency':'USD','fxRate':2})

    def test_fx_lookup_rejects_unavailable_rate(self):
        with patch.object(server,'chart',return_value={'meta':{'regularMarketPrice':.92,'regularMarketTime':100}}):
            self.assertEqual(server.paper_fx('USD')['rate'],.92)
        with patch.object(server,'chart',side_effect=RuntimeError('offline')):
            with self.assertRaises(ValueError):
                server.paper_fx('USD')
        self.assertEqual(server.paper_fx('EUR')['rate'],1)


class LiquidityTests(unittest.TestCase):
    setUp = test_paper.PaperTests.setUp

    def test_dollar_proceeds_fund_dollar_purchases_then_euros_and_count_in_value(self):
        self.paper.create(2,1000)
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':1,'price':100,'currency':'USD','fxRate':.9})
        self.paper.trade(2,{'identifier':'TEST','side':'sell','shares':1,'price':100,'currency':'USD','fxRate':.9})
        p=self.paper.portfolio(2)
        self.assertEqual((p['account']['cash'],p['account']['cash_usd']),(910,100))
        self.assertAlmostEqual(p['value'],910+100*.9)  # sold money is still part of the portfolio value
        self.paper.trade(2,{'identifier':'OTHER','side':'buy','shares':1,'price':150,'currency':'USD','fxRate':.9})
        p=self.paper.portfolio(2)
        self.assertEqual(p['account']['cash_usd'],0)
        self.assertAlmostEqual(p['account']['cash'],910-50*.9)

    def test_user_can_correct_each_liquidity_balance(self):
        self.paper.create(2,1000)
        self.paper.set_cash(2,{'currency':'USD','amount':'12,5'})
        self.paper.set_cash(2,{'currency':'EUR','amount':0})
        account=self.paper.portfolio(2)['account']
        self.assertEqual((account['cash'],account['cash_usd']),(0,12.5))
        for bad in ({'currency':'GBP','amount':1},{'currency':'EUR','amount':-1},{'currency':'EUR','amount':'x'}):
            with self.assertRaises(ValueError): self.paper.set_cash(2,bad)
