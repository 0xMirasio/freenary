import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from trading import session_quote


class SessionQuoteTests(unittest.TestCase):
    row = {"preMarketPrice": 101, "preMarketChange": 1, "preMarketChangePercent": 1,
           "postMarketPrice": 99, "postMarketChange": -1, "postMarketChangePercent": -1}

    def quote(self, state, **extra):
        return session_quote({**self.row, "marketState": state, **extra})

    def test_pre_market(self):
        self.assertEqual(self.quote("PRE"), {"phase": "pre", "price": 101, "change": 1, "percent": 1})

    def test_post_market_lasts_until_the_next_pre_market(self):
        for state in ("POST", "POSTPOST", "CLOSED", "PREPRE"):
            self.assertEqual(self.quote(state)["price"], 99, state)

    def test_nothing_during_the_session_or_without_a_price(self):
        self.assertIsNone(self.quote("REGULAR"))
        self.assertIsNone(self.quote("PRE", preMarketPrice=None))


if __name__ == "__main__":
    unittest.main()
