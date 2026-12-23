"""The real portfolio cache must survive CRLF CSVs, and serve stale data while it refreshes."""
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class CacheTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        server.init_state()
        with server.db_connect() as db:
            db.execute("INSERT INTO users VALUES(2,'Alice','alice@example.com',X'00',X'00',1)")
            db.execute("INSERT INTO portfolios VALUES(2,?,'pf.csv',1)", ('ISIN;groups_name;total_share;PRU\r\nLIQUIDITY_EURO;CTO;100;1\r\n',))
        self.addCleanup(server.CACHE.clear)

    def test_crlf_csv_is_not_rewritten_on_every_call(self):
        first = server.source_for(2)
        mtime = first.stat().st_mtime_ns
        time.sleep(0.02)
        self.assertEqual(server.source_for(2).stat().st_mtime_ns, mtime)

    def test_cached_portfolio_answers_and_refreshes_stale_data_in_background(self):
        built = server.build_portfolio(2)
        self.assertEqual(built['value'], 100)
        with patch.object(server, '_build_portfolio', side_effect=AssertionError('no rebuild while fresh')):
            self.assertIs(server.build_portfolio(2), built)
        key = str(server.source_for(2))
        server.CACHE[key]['at'] -= server.CACHE_SECONDS + 1
        with patch.object(server, 'refresh_in_background') as refresh:
            self.assertIs(server.build_portfolio(2), built)  # stale value at once
            refresh.assert_called_once()

    def test_old_cache_waits_for_current_quotes(self):
        built = server.build_portfolio(2)
        server.CACHE[str(server.source_for(2))]['at'] -= server.CACHE_EXPIRED + 1
        rebuilt = server.build_portfolio(2)
        self.assertIsNot(rebuilt, built)  # a live market must show today's prices, not this morning's
        self.assertGreaterEqual(rebuilt['updatedAt'], built['updatedAt'])


if __name__ == '__main__':
    unittest.main()
