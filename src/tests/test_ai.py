"""AI tab: read-only tokens limited to the ticked portfolios and data, the monthly prompt and the published reviews."""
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
import backup


def offline(_):
    raise ValueError('offline')


class AiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        for name, value in (('quote', offline), ('usd_rate', None)):
            patcher = patch.object(server.paper_service, name, value); patcher.start(); self.addCleanup(patcher.stop)
        server.init_state()
        with server.db_connect() as db:
            for uid, name in ((2, 'alice'), (3, 'bob')):
                db.execute("INSERT INTO users(id,name,email,salt,password_hash,created_at) VALUES(?,?,?,?,?,1)", (uid, name, f'{name}@x.fr', b'0', b'0'))
                db.execute('INSERT INTO sessions VALUES(?,?,?)', (hashlib.sha256(name.encode()).hexdigest(), uid, int(time.time()) + 600))
        self.http = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.addCleanup(self.http.server_close); self.addCleanup(self.http.shutdown)
        self.base = f'http://127.0.0.1:{self.http.server_port}'
        self.book = server.paper_service.create_book(2, 'Tech', 1000)
        server.paper_service.trade(self.book, {'identifier': 'NVDA', 'side': 'buy', 'shares': 2, 'price': 100})

    def call(self, path, body=None, cookie='alice', bearer=None):
        headers = {'Content-Type': 'application/json'}
        if bearer: headers['Authorization'] = 'Bearer ' + bearer
        else: headers['Cookie'] = 'freenary_session=' + cookie
        request = Request(self.base + path, data=None if body is None else json.dumps(body).encode(), headers=headers)
        try:
            with urlopen(request) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            return error.code, json.load(error)

    def token(self, portfolios, data):
        status, created = self.call('/api/ai/tokens', {'name': 'Claude', 'scopes': {'portfolios': portfolios, 'data': data}})
        self.assertEqual(status, 200, created)
        return created

    def test_config_offers_every_portfolio_data_and_aspect(self):
        config = self.call('/api/ai/config')[1]
        self.assertEqual([p['id'] for p in config['portfolios']], ['real', f'v{self.book}'])
        self.assertEqual(len(config['data']), 7)
        self.assertEqual(len(config['aspects']), 13)

    def test_token_reads_only_what_was_ticked(self):
        everything = self.token(['real', f'v{self.book}'], ['valuation', 'history', 'operations', 'deposits', 'gains', 'dividends', 'news'])
        status, data = self.call('/api/ai/portfolio', bearer=everything['token'])
        self.assertEqual(status, 200)
        virtual = data['portfolios'][1]
        self.assertEqual((virtual['name'], virtual['value'], virtual['depositTotal']), ('Tech', 1000, 1000))
        self.assertEqual(virtual['positions'][0]['identifier'], 'NVDA')
        self.assertIn('performance', virtual)
        self.assertEqual(virtual['operations'][0]['side'], 'buy')
        narrow = self.token([f'v{self.book}'], ['valuation'])
        data = self.call('/api/ai/portfolio', bearer=narrow['token'])[1]
        self.assertEqual([p['id'] for p in data['portfolios']], [f'v{self.book}'])
        for hidden in ('history', 'operations', 'deposits', 'gains', 'performance'):
            self.assertNotIn(hidden, data['portfolios'][0])
        self.assertNotIn('upcomingDividends', data['portfolios'][0]['positions'][0])
        # Only read access: the token opens no session endpoint, and a wrong token nothing.
        self.assertEqual(self.call('/api/portfolio', bearer=narrow['token'])[0], 401)
        self.assertEqual(self.call('/api/ai/portfolio', bearer='fai_wrong')[0], 401)

    def test_scopes_are_validated_and_isolated(self):
        self.assertEqual(self.call('/api/ai/tokens', {'name': 'x', 'scopes': {'portfolios': [], 'data': ['valuation']}})[0], 400)
        self.assertEqual(self.call('/api/ai/tokens', {'name': 'x', 'scopes': {'portfolios': ['real'], 'data': ['secret']}})[0], 400)
        # Bob cannot give his token access to Alice's virtual portfolio.
        self.assertEqual(self.call('/api/ai/tokens', {'name': 'x', 'scopes': {'portfolios': [f'v{self.book}'], 'data': ['valuation']}}, cookie='bob')[0], 400)

    def test_prompt_publish_read_and_revoke(self):
        created = self.token(['real', f'v{self.book}'], ['valuation', 'gains'])
        status, result = self.call('/api/ai/prompt', {'tokenId': created['id'], 'aspects': ['summary', 'advice'], 'day': 1, 'time': '08:00'})
        self.assertEqual(status, 200)
        prompt = result['prompt']
        for expected in (created['token'], '/api/ai/portfolio', '/api/ai/reports', '`## Synthèse`', '`## Conseils`', 'Markdown', 'pas de HTML', 'le 1er à 08h00'):
            self.assertIn(expected, prompt)
        self.assertNotIn('`## Prévisions`', prompt)
        self.assertNotIn('{{', prompt)
        self.assertEqual(self.call('/api/ai/prompt', {'tokenId': created['id'], 'aspects': ['summary'], 'day': 31})[0], 400)
        status, published = self.call('/api/ai/reports', {'title': 'Bilan de décembre', 'content': '# Bilan\n\n## Résumé\n\n- ok'}, bearer=created['token'])
        self.assertEqual(status, 201)
        reports = self.call('/api/ai/reports')[1]
        self.assertEqual((reports['total'], reports['reports'][0]['source']), (1, 'Claude'))
        self.assertEqual(self.call('/api/ai/reports', cookie='bob')[1]['total'], 0)
        with server.db_connect() as db:
            dump = backup.export_profile(db, 2)
        self.assertIn('ai_reports', dump['tables'])
        self.assertNotIn('ai_tokens', dump['tables'])
        self.assertEqual(self.call('/api/ai/delete-token', {'id': created['id']})[0], 200)
        self.assertEqual(self.call('/api/ai/portfolio', bearer=created['token'])[0], 401)
        self.assertEqual(self.call('/api/ai/delete-report', {'id': published['id']})[0], 200)


if __name__ == '__main__':
    unittest.main()
