import json
import sqlite3
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import test_paper
import server

CSV = 'ISIN;groups_name;total_share;PRU\nAAA;PEA;2;100\nAAA;CTO;3;80\nLIQUIDITY_EURO;CTO;50;NONE\n'


class VirtualCsvTests(unittest.TestCase):
    setUp = test_paper.PaperTests.setUp

    def prepare(self, text=CSV):
        with patch.object(server,'RESOLUTION_CACHE',{}), patch.object(server,'yahoo_search',side_effect=lambda s:[{'symbol':s,'longname':s}]), patch.object(server,'chart',return_value={'meta':{'regularMarketPrice':120,'currency':'EUR'}}), patch.object(server,'fx_rates',return_value={'EUR':1,'USD':1}), patch.object(server,'ensure_icon',return_value=False):
            return server.prepare_paper_import(text)

    def test_import_preserves_envelopes_and_reimport_preserves_history(self):
        positions,cash,errors=self.prepare()
        self.assertEqual(errors,[])
        self.assertEqual(len(positions),2)
        self.assertEqual({p['group'] for p in positions},{'PEA','CTO'})
        self.paper.import_positions(2,positions,cash,CSV,'theorie.csv')
        p=self.paper.portfolio(2)
        self.assertEqual(p['account']['cash'],50)
        self.assertEqual(p['account']['initial_cash'],490)
        self.assertEqual(p['value'],650)
        self.assertEqual(p['sourceName'],'theorie.csv')
        self.paper.import_positions(2,positions[:1],10,CSV,'second.csv')
        p=self.paper.portfolio(2)
        self.assertEqual(len(p['positions']),1)
        self.assertEqual(p['account']['cash'],10)
        self.assertEqual(len(p['series']),2)
        with server.db_connect() as db:
            self.assertEqual(db.execute('SELECT value FROM portfolio_snapshots WHERE user_id=2').fetchone()[0],500)

    def test_edit_and_full_sale_affect_only_selected_envelope(self):
        positions,cash,_=self.prepare()
        self.paper.import_positions(2,positions,cash,CSV,'theorie.csv')
        self.paper.edit_position(2,{'identifier':'AAA','group':'PEA','shares':4,'pru':90})
        p=self.paper.portfolio(2)
        pea=next(p for p in p['positions'] if p['group']=='PEA')
        self.assertEqual(pea['cost'],360)
        self.assertEqual(pea['shares'],4)
        self.assertEqual(p['account']['cash'],50)
        self.paper.trade(2,{'identifier':'AAA','group':'PEA','side':'sell','shares':1,'sellAll':True,'price':130})
        p=self.paper.portfolio(2)
        self.assertEqual(len(p['positions']),1)
        self.assertEqual(p['positions'][0]['group'],'CTO')
        self.assertEqual(p['positions'][0]['shares'],3)
        self.assertEqual(p['account']['cash'],570)
        self.assertEqual(p['trades'][0]['price'],130)
        self.assertEqual(p['trades'][0]['shares'],4)
        self.assertEqual(p['trades'][1]['side'],'edit')
        with self.assertRaises(ValueError):
            self.paper.edit_position(2,{'identifier':'AAA','group':'PEA','shares':1,'pru':50})

    def test_reset_keeps_holdings_cash_import_and_journal(self):
        positions,cash,_=self.prepare()
        self.paper.import_positions(2,positions,cash,CSV,'theorie.csv')
        self.paper.edit_position(2,{'identifier':'AAA','group':'PEA','shares':4,'pru':90})
        before=self.paper.portfolio(2)
        self.paper.reset_graph(2)
        after=self.paper.portfolio(2)
        self.assertEqual(len(after['series']),1)
        self.assertEqual(after['series'][0]['value'],after['value'])
        for key in ('account','trades','sourceName'):
            self.assertEqual(after[key],before[key])
        for old,new in zip(before['positions'],after['positions']):
            self.assertEqual({k:v for k,v in old.items() if k!='variations'},{k:v for k,v in new.items() if k!='variations'})
            self.assertEqual(new['variations'],old['variations'])

    def test_duplicates_merge_and_nonfinite_inputs_rejected(self):
        positions,_,errors=self.prepare('ISIN;groups_name;total_share;PRU\nAAA;PEA;2;100\nAAA;PEA;3;80\n')
        self.assertEqual(errors,[])
        self.assertEqual(len(positions),1)
        self.assertEqual(positions[0]['shares'],5)
        self.assertEqual(positions[0]['cost'],440)
        _,_,errors=self.prepare(CSV.replace('2;100','nan;100'))
        self.assertTrue(errors)
        for quantity,pru in ((0,10),(-1,10),(1,-1),(1,'inf')):
            with self.assertRaises(ValueError):
                self.paper.edit_position(2,{'identifier':'AAA','group':'PEA','shares':quantity,'pru':pru})

    def test_migration_preserves_old_positions_and_trades_and_is_idempotent(self):
        with server.db_connect() as db:
            db.execute('DROP TABLE paper_positions')
            db.execute('CREATE TABLE paper_positions(user_id INTEGER,identifier TEXT,name TEXT,shares REAL,cost REAL,price REAL,quoted_at INTEGER,PRIMARY KEY(user_id,identifier))')
            db.execute("INSERT INTO paper_positions VALUES(2,'OLD','Old holding',3,120,60,0)")
            db.execute('DROP TABLE paper_trades')
            db.execute('CREATE TABLE paper_trades(id INTEGER PRIMARY KEY,user_id INTEGER,identifier TEXT,side TEXT,shares REAL,price REAL,recorded_at INTEGER)')
            db.execute("INSERT INTO paper_trades VALUES(7,2,'OLD','buy',3,40,1)")
        server.init_state()
        server.init_state()
        with server.db_connect() as db:
            row=db.execute('SELECT * FROM paper_positions').fetchone()
            self.assertEqual(row['shares'],3)
            self.assertEqual(row['cost'],120)
            self.assertEqual(row['group_name'],'Virtuel')
            self.assertEqual(db.execute('SELECT group_name FROM paper_trades WHERE id=7').fetchone()[0],'Virtuel')

    def test_http_validation_auth_and_isolation(self):
        positions,cash,_=self.prepare()
        self.paper.create(1,500)
        http=server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler)
        thread=threading.Thread(target=http.serve_forever,daemon=True)
        thread.start()
        def request(path,body,auth=True,csv=False):
            headers={'Content-Type':'text/csv' if csv else 'application/json'}
            if auth: headers['Cookie']='freenary_session=test'
            raw=body.encode() if csv else json.dumps(body).encode()
            return urlopen(Request(f'http://127.0.0.1:{http.server_port}'+path,data=raw,headers=headers))
        try:
            with patch.object(server,'paper_service',self.paper), patch.object(server,'prepare_paper_import',return_value=(positions,cash,[])):
                for endpoint in ('/api/virtual/reset-graph','/api/virtual/position/edit','/api/virtual/position/sell'):
                    with self.assertRaises(HTTPError) as exc:
                        request(endpoint,{},False)
                    self.assertEqual(exc.exception.code,401)
                with self.assertRaises(HTTPError) as exc:
                    request('/api/virtual/import',CSV,csv=True)
                self.assertEqual(exc.exception.code,404)
                self.paper.import_positions(2,positions,cash,CSV,'legacy.csv')
                for endpoint,body in (('/api/virtual/reset-graph',{}),('/api/virtual/position/sell',{'identifier':'AAA','group':'PEA','price':150})):
                    with self.assertRaises(HTTPError) as exc:
                        request(endpoint,body)
                    self.assertEqual(exc.exception.code,400)
                with request('/api/virtual/position/edit',{'identifier':'AAA','group':'PEA','shares':5,'pru':70,'user_id':1}) as response:
                    self.assertEqual(response.status,200)
                before=self.paper.portfolio(2)
                for extra in ({'sellAll':False},{'sellAll':'false'},{'sellAll':False,'shares':0},{'sellAll':False,'shares':6},{'sellAll':False,'shares':-1}):
                    with self.assertRaises(HTTPError) as exc:
                        request('/api/virtual/position/sell',{'identifier':'AAA','group':'PEA','price':150,'confirmed':True,**extra})
                    self.assertEqual(exc.exception.code,400)
                self.assertEqual(self.paper.portfolio(2)['trades'],before['trades'])
                with request('/api/virtual/position/sell',{'identifier':'AAA','group':'PEA','price':100,'currency':'USD','fxRate':.9,'confirmed':True,'sellAll':False,'shares':1.5}) as response:
                    self.assertEqual(response.status,200)
                partial=self.paper.portfolio(2)
                pea=next(p for p in partial['positions'] if p['group']=='PEA')
                self.assertEqual(pea['shares'],3.5)
                self.assertEqual(pea['cost'],245)
                self.assertEqual(partial['account']['cash'],50)
                self.assertEqual(partial['account']['cash_usd'],150)
                self.assertEqual(partial['trades'][0]['currency'],'USD')
                with request('/api/virtual/position/sell',{'identifier':'AAA','group':'PEA','price':0,'confirmed':True,'user_id':1}) as response:
                    self.assertEqual(response.status,200)
                with request('/api/virtual/reset-graph',{'confirmed':True,'user_id':1}) as response:
                    self.assertEqual(response.status,200)
                self.assertEqual(self.paper.portfolio(1)['account']['cash'],500)
                self.assertEqual(len(self.paper.portfolio(2)['series']),1)
            with patch.object(server,'paper_service',self.paper):
                with self.assertRaises(HTTPError) as exc:
                    request('/api/virtual/import','invalid',csv=True)
                self.assertEqual(exc.exception.code,404)
        finally:
            http.shutdown();http.server_close();thread.join()
