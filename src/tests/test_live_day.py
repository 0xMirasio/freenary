"""1D compares the current price with yesterday, even when the daily series misses that session."""
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from variations import market_variations, pack_market_history


def stamp(day, hour=15):
    return int(datetime(2026, 12, day, hour, tzinfo=timezone.utc).timestamp())


def market(bars, price, at, previous=None):
    return {'meta': {'regularMarketPrice': price, 'regularMarketTime': at, 'exchangeTimezoneName': 'UTC', 'previousClose': previous},
            'timestamp': [t for t, _ in bars], 'indicators': {'quote': [{'close': [c for _, c in bars]}]}}


class LiveDayTests(unittest.TestCase):
    def test_missing_session_in_the_daily_series(self):
        daily = market([(stamp(18), 106.17), (stamp(21), 99.37), (stamp(22), None), (stamp(23), 94.25)], 94.25, stamp(23, 19))
        self.assertAlmostEqual(market_variations(pack_market_history(daily), 100, 1.0)['1d']['percent'], -5.15, delta=0.02)  # two sessions
        daily['recent'] = market([(stamp(21), 99.4), (stamp(22), 93.07), (stamp(23), 94.25)], 94.25, stamp(23, 19), previous=93.03)
        today = market_variations(pack_market_history(daily), 100, 1.0)['1d']
        self.assertAlmostEqual(today['percent'], (94.25 / 93.03 - 1) * 100, places=6)  # current price vs yesterday
        self.assertAlmostEqual(today['amount'], 122, places=6)
        week = market_variations(pack_market_history(daily), 100, 1.0)['7d']
        self.assertIsNotNone(week)

    def test_the_missing_day_is_added_without_intraday_previous_close(self):
        daily = market([(stamp(21), 100.0), (stamp(23), 110.0)], 110.0, stamp(23, 19))
        daily['recent'] = market([(stamp(22), 105.0), (stamp(23), 110.0)], 110.0, stamp(23, 19))
        self.assertAlmostEqual(market_variations(pack_market_history(daily), 1, 1.0)['1d']['amount'], 5.0)


if __name__ == '__main__':
    unittest.main()
