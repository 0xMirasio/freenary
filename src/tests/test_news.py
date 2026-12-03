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


class NewsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        server.init_state()
        with server.db_connect() as db:
            for uid, name in ((2, 'alice'), (3, 'bob')):
                db.execute("INSERT INTO users VALUES(?,?,?,X'00',X'00',1)", (uid, name, name + '@example.com'))
                db.execute('INSERT INTO sessions VALUES(?,?,?)', (hashlib.sha256(name.encode()).hexdigest(), uid, int(time.time()) + 60))
        self.news = server.news_service
        self.http = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.addCleanup(self.http.server_close); self.addCleanup(self.http.shutdown)
        self.base = f'http://127.0.0.1:{self.http.server_port}'

    def call(self, path, body=None, cookie=None, token=None):
        headers = {'Content-Type': 'application/json'}
        if cookie: headers['Cookie'] = 'freenary_session=' + cookie
        if token: headers['Authorization'] = 'Bearer ' + token
        request = Request(self.base + path, data=None if body is None else json.dumps(body).encode(), headers=headers)
        try:
            with urlopen(request) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            return error.code, json.load(error)

    def test_requires_session_and_valid_token(self):
        self.assertEqual(self.call('/api/news')[0], 401)
        self.assertEqual(self.call('/api/news/config')[0], 401)
        self.assertEqual(self.call('/api/news/tokens', {'name': 'x'})[0], 401)
        article = {'isin': 'FR0000120271', 'title': 'T', 'content': 'C'}
        self.assertEqual(self.call('/api/news/articles', article)[0], 401)
        self.assertEqual(self.call('/api/news/articles', article, token='fnk_wrong')[0], 401)

    def test_token_publish_dedup_pagination_and_isolation(self):
        status, created = self.call('/api/news/tokens', {'name': 'Claude horaire'}, 'alice')
        self.assertEqual(status, 200); token = created['token']
        config = self.call('/api/news/config', cookie='alice')[1]
        self.assertNotIn(token, json.dumps(config))
        article = {'isin': 'fr0000120271', 'title': 'Résultats', 'content': '**Bon** trimestre\n\n- point'}
        self.assertEqual(self.call('/api/news/articles', article, token=token), (200, {'created': 1, 'duplicates': 0}))
        self.assertEqual(self.call('/api/news/articles', article, token=token)[1], {'created': 0, 'duplicates': 1})
        batch = {'articles': [{'isin': 'US0378331005', 'title': f'N{i}', 'content': 'c'} for i in range(55)]}
        self.assertEqual(self.call('/api/news/articles', batch, token=token)[0], 400)
        for start in (0, 20, 40):
            part = {'articles': [{'isin': 'US0378331005', 'title': f'N{i}', 'content': 'c'} for i in range(start, min(start + 20, 55))]}
            self.assertEqual(self.call('/api/news/articles', part, token=token)[0], 200)
        first = self.call('/api/news?page=1', cookie='alice')[1]
        self.assertEqual((first['total'], first['pages'], len(first['articles'])), (56, 2, 50))
        self.assertEqual(len(self.call('/api/news?page=2', cookie='alice')[1]['articles']), 6)
        self.assertEqual(self.call('/api/news?page=99', cookie='alice')[1]['page'], 2)
        only = self.call('/api/news?identifier=FR0000120271', cookie='alice')[1]
        self.assertEqual(only['articles'][0]['source'], 'Claude horaire')
        self.assertEqual(self.call('/api/news', cookie='bob')[1]['total'], 0)
        self.assertEqual(self.call('/api/news/delete-article', {'id': only['articles'][0]['id']}, 'bob')[0], 400)
        self.assertEqual(self.call('/api/news/delete-article', {'id': only['articles'][0]['id']}, 'alice')[0], 200)

    def test_score_sentiment_and_prompt_template(self):
        token = self.call('/api/news/tokens', {'name': 'k'}, 'alice')[1]
        base = {'isin': 'FR1', 'title': 'T', 'content': 'c'}
        for bad in ({'score': 0}, {'score': 6}, {'score': '4'}, {'score': True}, {'sentiment': 'up'}):
            self.assertEqual(self.call('/api/news/articles', {**base, **bad}, token=token['token'])[0], 400)
        self.call('/api/news/articles', {**base, 'score': 5, 'sentiment': 'bearish'}, token=token['token'])
        self.call('/api/news/articles', {**base, 'title': 'D'}, token=token['token'])
        items = self.call('/api/news', cookie='alice')[1]['articles']
        self.assertEqual({(a['title'], a['score'], a['sentiment']) for a in items}, {('T', 5, 'bearish'), ('D', 3, 'neutral')})
        prompt = self.call('/api/news/prompt', {'tokenId': token['id'], 'identifiers': ['FR1', 'US2'], 'time': '06:30'}, 'alice')[1]['prompt']
        self.assertNotIn('{{', prompt)
        english = self.call('/api/news/prompt', {'tokenId': token['id'], 'identifiers': ['FR1'], 'time': '06:30', 'lang': 'en'}, 'alice')[1]['prompt']
        self.assertIn('Role and objective', english); self.assertNotIn('{{', english); self.assertIn('once a day at 06:30', english); self.assertIn('yesterday', english); self.assertNotIn('last 72 hours', english)
        self.assertIn('à 06h30, heure de Paris', prompt); self.assertIn('la veille', prompt); self.assertNotIn('72 dernières', prompt)
        for expected in ('bullish', 'Bearer ' + token['token'], '(2)', '- FR1', '- US2'):
            self.assertIn(expected, prompt.replace('Toutes', 'toutes'))

    def test_instrument_list_follows_tradingview(self):
        with server.db_connect() as db:
            db.execute("INSERT INTO trading_watchlist VALUES(2,'ZZZ')")
            db.execute("INSERT INTO trading_watchlist VALUES(2,'AAA')")
            db.execute("INSERT INTO trading_order VALUES(2,'ZZZ',NULL,0)")
        config = self.call('/api/news/config', cookie='alice')[1]
        self.assertEqual([item['identifier'] for item in config['instruments']], ['ZZZ', 'AAA'])
        self.assertTrue(all('Suivi' in item['sources'] for item in config['instruments']))
        self.call('/api/trading/watchlist', {'identifier': 'ZZZ', 'remove': True}, 'alice')
        self.assertEqual([item['identifier'] for item in self.call('/api/news/config', cookie='alice')[1]['instruments']], ['AAA'])

    def test_default_and_invalid_schedule_time(self):
        token = self.call('/api/news/tokens', {'name': 'k'}, 'alice')[1]
        body = {'tokenId': token['id'], 'identifiers': ['FR1']}
        self.assertIn('à 08h00', self.call('/api/news/prompt', body, 'alice')[1]['prompt'])
        for bad in ('24:00', '8:00', '12:60', 'noon', 5):
            self.assertEqual(self.call('/api/news/prompt', {**body, 'time': bad}, 'alice')[0], 400)
        self.assertIn('à 23h59', self.call('/api/news/prompt', {**body, 'time': '23:59'}, 'alice')[1]['prompt'])

    def test_validation(self):
        token = self.call('/api/news/tokens', {'name': 'k'}, 'alice')[1]['token']
        for bad in ({'isin': 'bad isin', 'title': 't', 'content': 'c'}, {'isin': 'FR1', 'title': '', 'content': 'c'},
                    {'isin': 'FR1', 'title': 't', 'content': 'x' * 20001}, {'isin': 'FR1', 'title': 't'}):
            self.assertEqual(self.call('/api/news/articles', bad, token=token)[0], 400)

    def test_tracking_prompt_and_revocation(self):
        token = self.call('/api/news/tokens', {'name': 'k'}, 'alice')[1]
        self.assertEqual(self.call('/api/news/tracked', {'identifiers': ['us0378331005', 'FR0000120271']}, 'alice')[1],
                         {'tracked': ['FR0000120271', 'US0378331005']})
        config = self.call('/api/news/config', cookie='alice')[1]
        self.assertEqual([i['identifier'] for i in config['instruments'] if i['tracked']], ['FR0000120271', 'US0378331005'])
        self.assertEqual(self.call('/api/news/prompt', {'tokenId': token['id'], 'identifiers': [], 'time': '08:00'}, 'alice')[0], 400)
        self.assertEqual(self.call('/api/news/prompt', {'tokenId': token['id'], 'identifiers': ['FR0000120271'], 'time': '08:00'}, 'bob')[0], 400)
        prompt = self.call('/api/news/prompt', {'tokenId': token['id'], 'identifiers': ['FR0000120271'], 'time': '08:00'}, 'alice')[1]['prompt']
        self.assertIn(token['token'], prompt)
        self.assertIn(self.base + '/api/news/articles', prompt)
        self.assertIn('FR0000120271', prompt)
        self.assertEqual(self.call('/api/news/delete-token', {'id': token['id']}, 'bob')[0], 400)
        self.assertEqual(self.call('/api/news/delete-token', {'id': token['id']}, 'alice')[0], 200)
        self.assertEqual(self.call('/api/news/articles', {'isin': 'FR1', 'title': 't', 'content': 'c'}, token=token['token'])[0], 401)


if __name__ == '__main__':
    unittest.main()
