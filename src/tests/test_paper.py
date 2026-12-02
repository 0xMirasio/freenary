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
from paper import PaperService, compare_series


class PaperTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key,value in {'STATE':root/'state','DB_PATH':root/'state/db.sqlite','IMPORTS':root/'imports'}.items():
            patcher = patch.object(server,key,value)
            patcher.start()
            self.addCleanup(patcher.stop)
        server.init_state()
        icons = patch.object(server,'ensure_icon',return_value=False)
        icons.start()
        self.addCleanup(icons.stop)
        with server.db_connect() as db:
            db.execute("INSERT INTO users VALUES(2,'Alice','alice@example.com',X'00',X'00',1)")
            db.execute('INSERT INTO sessions VALUES(?,2,?)',(hashlib.sha256(b'test').hexdigest(),int(time.time())+60))
            db.execute('INSERT INTO portfolio_snapshots VALUES(2,1,500)')
        def unavailable(_):
            raise ValueError('offline')
        self.paper = PaperService(server.db_connect, unavailable)

    def buy(self, quantity=2, price=100, uid=2):
        self.paper.trade(uid,{'identifier':'TEST','side':'buy','shares':quantity,'price':price})

    def test_buy_sell_cash_weighted_cost_and_persistence(self):
        self.paper.create(2,1000)
        self.buy()
        self.buy(2,200)
        p=self.paper.portfolio(2)
        self.assertEqual(p['account']['cash'],400)
        self.assertEqual(p['positions'][0]['shares'],4)
        self.assertEqual(p['positions'][0]['pru'],150)
        self.paper.trade(2,{'identifier':'TEST','side':'sell','shares':1,'price':250})
        p=PaperService(server.db_connect,self.paper.quote).portfolio(2)
        self.assertEqual(p['account']['cash'],650)
        self.assertEqual(p['positions'][0]['cost'],450)
        self.assertEqual(p['positions'][0]['shares'],3)
        self.assertEqual(p['gain'],400)
        self.assertEqual(len(p['trades']),3)
        self.assertFalse(p['positions'][0]['quoteAvailable'])
        self.paper.trade(2,{'identifier':'TEST','side':'sell','shares':3,'price':250})
        self.assertEqual(self.paper.portfolio(2)['positions'],[])
        with server.db_connect() as db:
            self.assertEqual(db.execute('SELECT value FROM portfolio_snapshots WHERE user_id=2').fetchone()[0],500)

    def test_rejects_invalid_orders_without_changing_balance(self):
        self.paper.create(2,1000)
        for quantity,price in ((-1,100),(1,-1),(float('nan'),1),(1,float('inf')),(0,10),(11,100)):
            with self.assertRaises(ValueError):
                self.buy(quantity,price)
        with self.assertRaises(ValueError):
            self.paper.trade(2,{'identifier':'TEST','side':'sell','shares':1,'price':10})
        with self.assertRaises(ValueError):
            self.paper.create(2,2000)
        p=self.paper.portfolio(2)
        self.assertEqual(p['account']['cash'],1000)
        self.assertEqual(p['trades'],[])

    def test_market_valuation_and_offline_fallback(self):
        self.paper.create(2,1000)
        self.buy()
        self.paper.quote=lambda _: {'priceEur':125,'name':'Test asset'}
        p=self.paper.portfolio(2,True)
        self.assertEqual(p['value'],1050)
        self.assertEqual(p['gain'],50)
        self.assertTrue(p['positions'][0]['quoteAvailable'])
        self.paper.quote=lambda _: (_ for _ in ()).throw(ValueError('offline'))
        p=self.paper.portfolio(2,True)
        self.assertEqual(p['value'],1050)
        self.assertFalse(p['positions'][0]['quoteAvailable'])

    def test_concurrent_orders_cannot_overspend(self):
        self.paper.create(2,100)
        successes=[]
        def order():
            try:
                self.buy(1,100)
                successes.append(True)
            except ValueError:
                pass
        threads=[threading.Thread(target=order) for _ in range(2)]
        for thread in threads: thread.start()
        for thread in threads: thread.join()
        self.assertEqual(len(successes),1)
        self.assertEqual(self.paper.portfolio(2)['account']['cash'],0)

    def test_http_authentication_and_account_isolation(self):
        self.paper.create(1,500)
        patcher=patch.object(server,'paper_service',self.paper)
        patcher.start()
        self.addCleanup(patcher.stop)
        http=server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler)
        thread=threading.Thread(target=http.serve_forever,daemon=True)
        thread.start()
        base=f'http://127.0.0.1:{http.server_port}'
        try:
            for endpoint in ('/api/virtual','/api/comparison','/api/virtual/quote?identifier=AAPL'):
                with self.assertRaises(HTTPError) as exc:
                    urlopen(base+endpoint)
                self.assertEqual(exc.exception.code,401)
            for endpoint,body in (('/api/virtual/create',{'initialCash':1000,'user_id':1}),('/api/virtual/trade',{'identifier':'TEST','side':'buy','shares':2,'price':100,'user_id':1})):
                raw=json.dumps(body).encode()
                with self.assertRaises(HTTPError) as exc:
                    urlopen(Request(base+endpoint,data=raw,headers={'Content-Type':'application/json'}))
                self.assertEqual(exc.exception.code,401)
                with urlopen(Request(base+endpoint,data=raw,headers={'Content-Type':'application/json','Cookie':'freenary_session=test'})) as response:
                    self.assertEqual(response.status,200)
            with urlopen(Request(base+'/api/virtual',headers={'Cookie':'freenary_session=test'})) as response:
                p=json.load(response)
                self.assertEqual(p['account']['user_id'],2)
                self.assertEqual(p['account']['cash'],800)
            self.assertEqual(self.paper.portfolio(1)['account']['cash'],500)
            self.assertEqual(self.paper.portfolio(1)['positions'],[])
        finally:
            http.shutdown(); http.server_close(); thread.join()

    def test_normalization_uses_common_start_and_no_future_prices(self):
        real=[{'time':1,'value':100},{'time':3,'value':110},{'time':5,'value':120}]
        virtual=[{'time':2,'value':1000},{'time':4,'value':1300}]
        result=compare_series(real,virtual)
        self.assertEqual(result[0],{'time':2,'real':0,'virtual':0})
        self.assertAlmostEqual(result[1]['real'],10)
        self.assertEqual(result[1]['virtual'],0)
        self.assertAlmostEqual(result[-1]['virtual'],30)
        self.assertEqual(compare_series([],virtual),[])
        self.assertEqual(compare_series([{'time':1,'value':0}],virtual),[])

    def test_quote_rejects_missing_fx_instead_of_using_one_to_one(self):
        with patch.object(server,'resolve_asset',return_value={'symbol':'TEST','name':'Test'}), patch.object(server,'chart',side_effect=[{'meta':{'currency':'USD','regularMarketPrice':100}},ValueError('missing FX')]):
            with self.assertRaises(ValueError):
                server.paper_quote('TEST')
        with patch.object(server,'resolve_asset',return_value={'symbol':'TEST','name':'Test'}), patch.object(server,'chart',side_effect=[{'meta':{'currency':'USD','regularMarketPrice':100}},{'meta':{'regularMarketPrice':.9}}]):
            self.assertEqual(server.paper_quote('TEST')['priceEur'],90)
