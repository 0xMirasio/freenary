import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from trading import SCHEMA, TradingService, extract_bars

START = 1_797_516_000  # on the hour


def market(*rows):
    keys = ("open", "high", "low", "close", "volume")
    return {
        "meta": {"currency": "EUR", "symbol": "MC.PA", "dataGranularity": "1h"},
        "timestamp": [row[0] for row in rows],
        "indicators": {"quote": [{key: [row[i+1] for row in rows] for i, key in enumerate(keys)}]},
    }


class LivePointTests(unittest.TestCase):
    def test_trailing_quote_is_folded_into_its_candle(self):
        bars, _ = extract_bars(market((START, 10, 11, 9, 10, 500), (START+1028, 12, 12, 12, 12, 0)), "1h")
        self.assertEqual(bars, [[START, 10, 12, 9, 12, 500, None]])

    def test_refreshes_do_not_accumulate_quotes(self):
        with tempfile.TemporaryDirectory() as folder:
            def connect():
                db = sqlite3.connect(Path(folder) / "test.sqlite3")
                db.row_factory = sqlite3.Row
                return db
            with closing(connect()) as db:
                db.executescript(SCHEMA)
            # No candle yet for the current hour: the quote stands alone until the next refresh.
            quotes = iter([START+3601, START+3663])
            old = (START, 10, 11, 9, 10, 500)
            service = TradingService(connect, lambda text: [], lambda identifier: identifier,
                                     lambda *args: market(old, ((stamp := next(quotes)), 12, 12, 12, 12, 0)))
            service.snapshot("MC", "1h", 0)
            row = service.snapshot("MC", "1h", 0)
            self.assertEqual([bar[0] for bar in json.loads(row["bars"])], [START, START+3663])


if __name__ == "__main__":
    unittest.main()
