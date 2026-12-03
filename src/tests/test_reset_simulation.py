import json
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import test_paper
import server


class ResetSimulationTests(unittest.TestCase):
    setUp = test_paper.PaperTests.setUp

    def seed(self):
        self.paper.create(2,1000)
        self.paper.trade(2,{'identifier':'TEST','side':'buy','shares':2,'price':100})
        with server.db_connect() as db:
            db.execute("INSERT INTO paper_imports VALUES(2,'legacy','old.csv',1)")

    def test_full_reset_clears_only_connected_users_virtual_state(self):
        self.seed()
        self.paper.create(1,500)
        self.paper.trade(1,{'identifier':'OTHER','side':'buy','shares':1,'price':50})
        with server.db_connect() as db:
            real={t:db.execute(f'SELECT * FROM {t} ORDER BY rowid').fetchall() for t in ('users','sessions','portfolios','portfolio_snapshots','asset_snapshots')}
        other=self.paper.portfolio(1)
        self.paper.reset_simulation(2,2500)
        p=self.paper.portfolio(2)
        self.assertEqual(p['account']['cash'],2500)
        self.assertEqual(p['account']['initial_cash'],2500)
        self.assertEqual(p['positions'],[])
        self.assertEqual(p['trades'],[])
        self.assertIsNone(p['sourceName'])
        self.assertEqual(len(p['series']),1)
        self.assertEqual(p['series'][0]['value'],2500)
        with server.db_connect() as db:
            for table,rows in real.items():
                self.assertEqual(db.execute(f'SELECT * FROM {table} ORDER BY rowid').fetchall(),rows)
        after=self.paper.portfolio(1)
        for key in ('positions','account','trades','series'):
            self.assertEqual(after[key],other[key])

    def test_invalid_capital_and_failed_reset_preserve_simulation(self):
        self.seed()
        before=self.paper.portfolio(2)
        for value in (None,0,-1,'nan','inf',1e13):
            with self.assertRaises(ValueError):
                self.paper.reset_simulation(2,value)
        with patch.object(self.paper,'snapshot',side_effect=RuntimeError('snapshot failed')):
            with self.assertRaises(RuntimeError):
                self.paper.reset_simulation(2,5000)
        after=self.paper.portfolio(2)
        for key in ('positions','account','trades','series','sourceName'):
            self.assertEqual(after[key],before[key])

    def test_http_confirmation_isolation_and_full_usd_sale(self):
        self.seed()
        self.paper.create(1,500)
        http=server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler)
        thread=threading.Thread(target=http.serve_forever,daemon=True);thread.start()
        def request(endpoint,body,auth=True):
            headers={'Content-Type':'application/json'}
            if auth:headers['Cookie']='freenary_session=test'
            return urlopen(Request(f'http://127.0.0.1:{http.server_port}'+endpoint,data=json.dumps(body).encode(),headers=headers))
        try:
            with patch.object(server,'paper_service',self.paper):
                for body,auth,status in (({'initialCash':2000,'confirmed':True},False,401),({'initialCash':2000},True,400),({'initialCash':2000,'confirmed':'true'},True,400),({'initialCash':-1,'confirmed':True},True,400)):
                    with self.assertRaises(HTTPError) as exc:
                        request('/api/virtual/reset-simulation',body,auth)
                    self.assertEqual(exc.exception.code,status)
                self.assertEqual(len(self.paper.portfolio(2)['positions']),1)
                with self.assertRaises(HTTPError) as exc:
                    request('/api/virtual/position/sell',{'identifier':'TEST','price':150,'currency':'USD','fxRate':0,'confirmed':True})
                self.assertEqual(exc.exception.code,400)
                with request('/api/virtual/position/sell',{'identifier':'TEST','price':150,'currency':'USD','fxRate':.9,'confirmed':True}) as response:
                    self.assertEqual(response.status,200)
                p=self.paper.portfolio(2)
                self.assertEqual(p['account']['cash'],800)
                self.assertEqual(p['account']['cash_usd'],300)
                self.assertEqual(p['positions'],[])
                self.assertEqual(p['trades'][0]['currency'],'USD')
                self.assertEqual(p['trades'][0]['original_price'],150)
                self.assertEqual(p['trades'][0]['price'],135)
                self.assertEqual(p['trades'][0]['shares'],2)
                with request('/api/virtual/reset-simulation',{'initialCash':3500,'confirmed':True,'user_id':1}) as response:
                    self.assertEqual(response.status,200)
                self.assertEqual(self.paper.portfolio(2)['account']['cash'],3500)
                self.assertEqual(self.paper.portfolio(1)['account']['cash'],500)
        finally:
            http.shutdown();http.server_close();thread.join()
