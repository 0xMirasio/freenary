import io
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class Response:
    def __init__(self, data=b"x" * 256):
        self.data = data

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self):
        return self.data


class FreenaryTests(unittest.TestCase):
    def test_random_demo_assets_and_cash_are_parsed(self):
        rows, errors = server.parse_csv_text(server.DEFAULT_CSV.read_text(encoding="utf-8-sig"))
        self.assertEqual(errors, [])
        self.assertEqual(len(rows), 7)
        cash = [row for row in rows if row["identifier"] == "LIQUIDITY_EURO"]
        self.assertEqual(sum(float(row["shares"]) for row in cash), 2465)

    def test_invalid_rows_return_each_reason(self):
        rows, errors = server.parse_csv_text("ISIN;groups_name;total_share;PRU\nAAPL;;abc;")
        self.assertEqual(len(rows), 1)
        self.assertEqual(len(errors), 3)
        self.assertTrue(any("groups_name" in error for error in errors))
        self.assertTrue(any("quantité" in error for error in errors))
        self.assertTrue(any("PRU" in error for error in errors))

    def test_sector_column_is_imported(self):
        rows, errors = server.parse_csv_text("ISIN;groups_name;total_share;PRU;Sector\nAAPL;CTO;2;100$;Energy\n")
        self.assertEqual(errors, [])
        self.assertEqual(rows[0]["sector"], "Energy")

    def test_name_is_resolved_from_identifier(self):
        row = server.clean_row({"ISIN": "US0378331005", "groups_name": "CTO", "total_share": "1", "PRU": "100$"})
        quote = {"symbol": "AAPL", "longname": "Apple Inc.", "quoteType": "EQUITY", "sector": "Technology"}
        server.RESOLUTION_CACHE.clear()
        with patch.object(server, "yahoo_search", return_value=[quote]):
            resolved = server.resolve_asset(row)
        self.assertEqual(resolved["symbol"], "AAPL")
        self.assertEqual(resolved["name"], "Apple Inc.")

    def test_total_return_is_calculated_from_pru_and_current_price(self):
        row = server.clean_row({"ISIN": "SAMPLE", "groups_name": "CTO", "total_share": "2", "PRU": "80€"})
        item = {
            "row": row, "index": 0,
            "resolved": {"symbol": "SAMPLE", "name": "Sample", "sector": "Diversifié"},
            "market": {"meta": {"currency": "EUR", "regularMarketPrice": 100}, "events": {"dividends": {}}},
            "fallback": None, "fallbackCurrency": "EUR", "futureDividend": None, "issue": None,
        }
        with patch.object(server, "ensure_icon", return_value=False):
            asset = server.finish_asset(item, {"EUR": 1.0, "USD": 0.8})
        self.assertEqual(asset["totalReturn"], 40)
        self.assertEqual(asset["totalReturnPercent"], 25)
        self.assertEqual(asset["priceUsd"], 125)
        self.assertEqual(asset["priceEur"], 100)
        self.assertEqual(asset["pruUsd"], 100)
        self.assertEqual(asset["pruEur"], 80)

    def test_future_declared_dividend_uses_api(self):
        payload = {"data": [{"ex_dividend_date": "2099-01-05", "payment_date": "2099-01-12", "amount": "0.42"}]}
        with patch.object(server, "ALPHA_VANTAGE_KEY", "test-key"), patch.object(server, "fetch_json", return_value=payload):
            dividend = server.future_dividend("US0378331005", "AAPL", {})
        self.assertEqual(dividend, {"date": "2099-01-12", "amount": 0.42, "currency": None,
                                    "source": "Alpha Vantage", "sourceUrl": "https://www.alphavantage.co/documentation/"})

    def test_declared_dividend_is_loaded_by_identifier(self):
        with patch.object(server, "datetime") as clock:
            clock.now.return_value = datetime(2026, 9, 1)
            dividend = server.future_dividend("IE000U9J8HX9", "JEPQ", {})
        self.assertEqual(dividend["date"], "2026-10-07")
        self.assertAlmostEqual(dividend["amount"], 0.2627)
        self.assertEqual(dividend["currency"], "USD")

    def test_csv_dividend_estimate_creates_one_year_of_payments(self):
        row = server.clean_row({"ISIN": "SAMPLE", "groups_name": "CTO", "total_share": "2", "PRU": "10€",
                                "dividends_ratio": "4", "dividends_payout_per_share": "0.50€"})
        payments = server.estimated_dividends(row)
        self.assertEqual(len(payments), 4)
        self.assertTrue(all(payment["estimated"] and payment["amount"] == 0.5 for payment in payments))

    def test_dividend_fallback_columns_must_be_complete(self):
        _, errors = server.parse_csv_text(
            "ISIN;groups_name;total_share;PRU;dividends_ratio;dividends_payout_per_share\nAAPL;CTO;1;100$;12;\n")
        self.assertTrue(any("doivent être renseignés ensemble" in error for error in errors))

    def test_icon_is_downloaded_automatically(self):
        # Downloaded logos go to the persistent state folder, not to the (ephemeral) public one.
        with tempfile.TemporaryDirectory() as directory, patch.object(server, "PUBLIC", Path(directory) / "public"), \
                patch.object(server, "STATE", Path(directory) / "state"), patch.object(server, "urlopen", return_value=Response()):
            self.assertTrue(server.ensure_icon("US0378331005", "AAPL", "apple.com"))
            self.assertTrue((Path(directory) / "state" / "icons" / "US0378331005.png").exists())

    def test_saved_portfolio_is_restored_from_database(self):
        csv_text = "ISIN;groups_name;total_share;PRU;LEI\nLIQUIDITY_EURO;CTO;200;NONE;NONE\n"
        originals = server.STATE, server.DB_PATH, server.IMPORTS
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            server.STATE, server.DB_PATH, server.IMPORTS = root / "state", root / "state" / "db.sqlite", root / "imports"
            server.init_state()
            with server.db_connect() as db:
                db.execute("INSERT INTO portfolios(user_id,csv_text,filename,updated_at) VALUES(1,?,?,1)", (csv_text, "cash.csv"))
            restored = server.source_for(1)
            self.assertEqual(restored.read_text(encoding="utf-8"), csv_text)
        server.STATE, server.DB_PATH, server.IMPORTS = originals

    def test_import_replaces_holdings_without_erasing_history(self):
        csv_text = "ISIN;groups_name;total_share;PRU\nLIQUIDITY_EURO;CTO;3000;NONE\n"
        originals = server.STATE, server.DB_PATH, server.IMPORTS
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            server.STATE, server.DB_PATH, server.IMPORTS = root / "state", root / "state" / "db.sqlite", root / "imports"
            server.init_state()
            with server.db_connect() as db:
                db.execute("INSERT INTO portfolio_snapshots(user_id,recorded_at,value) VALUES(1,1,3000)")
                db.execute("INSERT INTO asset_snapshots(user_id,asset_key,recorded_at,value) VALUES(1,'CTO|NBIS',1,3000)")
            server.save_import(1, csv_text, "updated.csv")
            with server.db_connect() as db:
                self.assertEqual(db.execute("SELECT count(*) FROM portfolio_snapshots WHERE user_id=1").fetchone()[0], 1)
                self.assertEqual(db.execute("SELECT count(*) FROM asset_snapshots WHERE user_id=1").fetchone()[0], 1)
                self.assertEqual(db.execute("SELECT filename FROM portfolios WHERE user_id=1").fetchone()[0], "updated.csv")
        server.STATE, server.DB_PATH, server.IMPORTS = originals

    def test_only_demo_user_receives_sample_assets(self):
        originals = server.STATE, server.DB_PATH, server.IMPORTS
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            server.STATE, server.DB_PATH, server.IMPORTS = root / "state", root / "state" / "db.sqlite", root / "imports"
            server.init_state()
            with server.db_connect() as db:
                demo_id = db.execute("SELECT id FROM users WHERE email='user'").fetchone()[0]
                salt = b"0" * 16
                cursor = db.execute("INSERT INTO users(name,email,salt,password_hash,created_at) VALUES(?,?,?,?,1)",
                                    ("Alice", "alice@example.com", salt, server.password_digest("password", salt)))
                regular_id = cursor.lastrowid
            self.assertEqual(server.source_for(demo_id), server.DEFAULT_CSV)
            self.assertIsNone(server.source_for(regular_id))
        server.STATE, server.DB_PATH, server.IMPORTS = originals


if __name__ == "__main__":
    unittest.main()
