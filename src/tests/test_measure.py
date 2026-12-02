import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class MeasureTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        server.init_state()
        with server.db_connect() as db:
            for uid in (2, 3):
                db.execute("INSERT INTO users VALUES(?,?,?,X'00',X'00',1)", (uid, f'u{uid}', f'u{uid}@example.com'))
                db.execute("INSERT INTO trading_watchlist VALUES(?,?)", (uid, 'AAPL'))
        self.workspace = server.trading_workspace

    def test_save_replace_remove_and_isolation(self):
        future = 2_000_000_000
        data = {'identifier': 'aapl', 'start': {'time': 1_700_000_000, 'price': 100}, 'end': {'time': future, 'price': 125.5}, 'short': True}
        saved = self.workspace.change_measure(2, data)
        self.assertEqual(saved, {'start': {'time': 1_700_000_000, 'price': 100.0}, 'end': {'time': future, 'price': 125.5}, 'short': True})
        self.assertIsNone(self.workspace.measure(3, 'AAPL'))
        data['end']['price'] = 90
        self.assertEqual(self.workspace.change_measure(2, data)['end']['price'], 90.0)
        self.assertIsNone(self.workspace.change_measure(2, {'identifier': 'AAPL', 'remove': True}))
        self.assertIsNone(self.workspace.measure(2, 'AAPL'))

    def test_validation(self):
        good = {'identifier': 'AAPL', 'start': {'time': 1, 'price': 1}, 'end': {'time': 2, 'price': 2}, 'short': False}
        for patch_ in ({'start': {'time': 1.5, 'price': 1}}, {'end': {'time': 2, 'price': -1}}, {'short': 'x'},
                       {'end': 'x'}, {'identifier': 'MSFT'}):
            with self.assertRaises(ValueError):
                self.workspace.change_measure(2, {**good, **patch_})


if __name__ == '__main__':
    unittest.main()
