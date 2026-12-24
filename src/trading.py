"""Instrument watchlists and persistent native-currency OHLCV history."""
from bisect import bisect_right
import json
import logging
import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from paper import CASH_CURRENCIES, identifier_value

SCHEMA = """
CREATE TABLE IF NOT EXISTS trading_watchlist (
    user_id INTEGER NOT NULL REFERENCES users(id),
    identifier TEXT NOT NULL,
    PRIMARY KEY (user_id, identifier)
);
CREATE TABLE IF NOT EXISTS trading_hidden (
    user_id INTEGER NOT NULL REFERENCES users(id),
    identifier TEXT NOT NULL,
    PRIMARY KEY (user_id, identifier)
);
CREATE TABLE IF NOT EXISTS trading_history (
    identifier TEXT NOT NULL,
    interval TEXT NOT NULL,
    attempted_at INTEGER NOT NULL,
    updated_at INTEGER,
    metadata TEXT,
    bars TEXT,
    PRIMARY KEY (identifier, interval)
);
"""
HOUR = 3600
PERIODS = {"1h": "1h", "1d": "1h", "1m": "1h", "6m": "1d", "1y": "1d", "all": "1d"}


def extended_sessions(meta):
    regular = meta.get("tradingPeriods") or {}
    current = meta.get("currentTradingPeriod") or {}
    sessions = []
    for phase in ("pre", "post"):
        periods = regular.get(phase, []) if isinstance(regular, dict) else []
        periods = [session for day in periods for session in day]
        if current.get(phase):
            periods.append(current[phase])
        for session in periods:
            start, end = session.get("start"), session.get("end")
            if isinstance(start, int) and isinstance(end, int) and end > start:
                sessions.append((start, end, phase))
    return sorted(set(sessions))


def current_extended_windows(meta):
    current = meta.get("currentTradingPeriod") or {}
    windows = []
    for phase in ("pre", "post"):
        session = current.get(phase) or {}
        start, end = session.get("start"), session.get("end")
        if type(start) is int and type(end) is int and end > start:
            windows.append({"phase": phase, "start": start, "end": end})
    return windows


def extended_quote(bars, meta, now):
    window = next((window for window in meta["extendedWindows"] if window["start"] <= now < window["end"]), None)
    if not window:
        return None
    start = window["start"]
    last = next((bar for bar in reversed(bars) if start <= bar[0] <= now and bar[6] == window["phase"]), None)
    if not last or now - last[0] >= 2*HOUR:
        return None
    if start - 7*24*HOUR <= meta["asOf"] <= start:
        reference = meta["price"]
    else:
        reference = next((bar[4] for bar in reversed(bars) if bar[0] < start and not bar[6]), None)
    if reference is None or reference <= 0:
        return None
    return {**window, "time": last[0], "percent": (last[4] - reference) / reference * 100,
            "price": last[4], "change": last[4] - reference}


def session_quote(row):
    """Pre or post-market price of a Yahoo quote; nothing while the session is running."""
    state = row.get("marketState") or ""
    if state == "PRE":
        phase = "pre"
    elif state == "REGULAR":
        return None
    else:
        phase = "post"  # after the close, and through the night until the next pre-market
    price, change, percent = (row.get(phase + "Market" + key) for key in ("Price", "Change", "ChangePercent"))
    if price is None or change is None or percent is None:
        return None
    digits = 2 if abs(price) >= 1 else 4  # Yahoo sends binary noise: 156.93550109
    return {"phase": phase, "price": round(price, digits), "change": round(change, digits), "percent": percent}


LIVE_REFRESH = 60  # seconds between provider calls while a market is trading
QUOTE_TTL = 900  # an older pre/post-market quote is no longer shown


def market_is_live(bars, now):
    """A regular-session bar from the last two hours means the instrument is trading right now."""
    return bool(bars) and now - bars[-1][0] < 2*HOUR


def is_live_point(bar):
    """Yahoo ends an hourly series with the latest quote: flat, without volume, stamped to the second."""
    return bar[1] == bar[2] == bar[3] == bar[4] and not bar[5] and bar[0] % 900 != 0


def fold_live_point(bars):
    """Fold the trailing quote into the candle it belongs to."""
    if len(bars) < 2 or not is_live_point(bars[-1]):
        return
    point, candle = bars[-1], bars[-2]
    if point[0] - candle[0] < HOUR and point[6] == candle[6]:
        candle[2], candle[3], candle[4] = max(candle[2], point[2]), min(candle[3], point[3]), point[4]
        bars.pop()


def extract_bars(market, interval):
    meta = market.get("meta") or {}
    if meta.get("dataGranularity") != interval:
        raise ValueError(f"Résolution de cotation indisponible : {interval}")
    quote = ((market.get("indicators") or {}).get("quote") or [{}])[0]
    bars = []
    sessions = extended_sessions(meta) if interval == "1h" else []
    starts = [session[0] for session in sessions]
    for index, timestamp in enumerate(market.get("timestamp") or []):
        values = [(quote.get(key) or [])[index] if index < len(quote.get(key) or []) else None
                  for key in ("open", "high", "low", "close", "volume")]
        if not all(isinstance(value, (int, float)) and math.isfinite(value) for value in values[:4]):
            continue
        volume = values[4]
        if not isinstance(volume, (int, float)) or not math.isfinite(volume) or volume < 0:
            volume = None
        preceding = bisect_right(starts, timestamp) - 1
        phase = sessions[preceding][2] if preceding >= 0 and timestamp < sessions[preceding][1] else None
        bars.append([int(timestamp), *values[:4], volume, phase])
    if not bars or not meta.get("currency"):
        raise ValueError("Aucune bougie exploitable pour cette cotation.")
    price = meta.get("regularMarketPrice")
    if interval == "1h":
        fold_live_point(bars)
    return bars, {
        "currency": meta["currency"],
        "timezone": meta.get("exchangeTimezoneName") or "UTC",
        "name": meta.get("longName") or meta.get("shortName"),
        "symbol": meta.get("symbol"),
        "exchange": meta.get("fullExchangeName"),
        "price": price if isinstance(price, (int, float)) and math.isfinite(price) else bars[-1][4],
        "asOf": meta.get("regularMarketTime") or bars[-1][0],
        "extendedWindows": current_extended_windows(meta) if interval == "1h" else [],
    }


def exchange_zone(metadata):
    try:
        return ZoneInfo(metadata["timezone"])
    except (ValueError, ZoneInfoNotFoundError):
        return ZoneInfo("UTC")


def session_change(bars, metadata):
    """Compare the last regular quote with the preceding session close."""
    zone = exchange_zone(metadata)
    current_day = datetime.fromtimestamp(metadata["asOf"], zone).date()
    previous_close = next(
        (bar[4] for bar in reversed(bars)
         if not bar[6] and datetime.fromtimestamp(bar[0], zone).date() < current_day),
        None,
    )
    if previous_close is None or previous_close <= 0:
        return {"change": None, "changePercent": None}
    change = metadata["price"] - previous_close
    return {"change": change, "changePercent": change / previous_close * 100}


class TradingService:
    def __init__(self, connect, csv_rows, resolve, fetch_market, refresh_logo=None, fetch_quotes=None):
        self.connect = connect
        self.csv_rows = csv_rows
        self.resolve = resolve
        self.fetch_market = fetch_market
        self.refresh_logo = refresh_logo
        self.locks = [threading.Lock() for _ in range(64)]
        self.provider_slots = threading.BoundedSemaphore(4)
        self.fetch_quotes = fetch_quotes
        self.quotes = {}  # symbol -> (read at, pre/post-market quote or None during the session)

    def refresh_quotes(self, symbols, now=None):
        if not self.fetch_quotes:
            return
        symbols, now = sorted(symbols), now or time.time()
        for offset in range(0, len(symbols), 50):
            for row in self.fetch_quotes(symbols[offset:offset+50]):
                self.quotes[row.get("symbol")] = (now, session_quote(row))

    def instruments(self, user_id, include_hidden=False):
        instruments = {}

        def add(identifier, source, name=None):
            try:
                identifier = identifier_value(identifier)
            except ValueError:
                return
            if identifier.startswith("PRIV-"):
                return  # a private ISIN has no market data
            item = instruments.setdefault(identifier, {"identifier": identifier, "sources": [], "name": None})
            if source not in item["sources"]:
                item["sources"].append(source)
            if name and not item["name"]:
                item["name"] = name

        with closing(self.connect()) as db:
            real = db.execute("SELECT csv_text FROM portfolios WHERE user_id=?", (user_id,)).fetchone()
            user = db.execute("SELECT email FROM users WHERE id=?", (user_id,)).fetchone()
            if real or (user and user["email"] == "user"):
                for row in self.csv_rows(real["csv_text"] if real else None):
                    try:
                        held = float(row["shares"].replace(",", ".")) > 0
                    except ValueError:
                        continue
                    if held and row["identifier"].upper() not in CASH_CURRENCIES:
                        add(row["identifier"], "Réel", row["name"])
            for row in db.execute("SELECT identifier,name FROM paper_positions WHERE user_id=? AND shares>0", (user_id,)):
                add(row["identifier"], "Virtuel", row["name"])
            for row in db.execute("SELECT identifier FROM trading_watchlist WHERE user_id=?", (user_id,)):
                add(row["identifier"], "Suivi")
            if not include_hidden:
                for row in db.execute("SELECT identifier FROM trading_hidden WHERE user_id=?", (user_id,)):
                    instruments.pop(row["identifier"], None)
            if instruments:
                for offset in range(0, len(instruments), 500):
                    ids = list(instruments)[offset:offset+500]
                    placeholders = ",".join("?" for _ in ids)
                    rows = db.execute(f"SELECT identifier,metadata,updated_at FROM trading_history WHERE interval='1h' AND identifier IN ({placeholders})", ids)
                    for row in rows:
                        if row["metadata"]:
                            meta = json.loads(row["metadata"])
                            item = instruments[row["identifier"]]
                            item.update(symbol=meta["symbol"], price=meta["price"], currency=meta["currency"],
                                        change=meta.get("change"), changePercent=meta.get("changePercent"),
                                        asOf=meta.get("asOf"), exchange=meta.get("exchange"))
                            item["name"] = item["name"] or meta["name"]
                            now = time.time()
                            read_at, quote = self.quotes.get(meta["symbol"], (0, None))
                            if now - read_at >= QUOTE_TTL:
                                # No recent quote: fall back on what the candles say of the current window.
                                quote = meta.get("extendedQuote")
                                if not (quote and quote["start"] <= now < quote["end"] and now - quote["time"] < 2*HOUR):
                                    quote = None
                            if quote:
                                item.update(pmPercent=quote["percent"], pmPhase=quote["phase"],
                                            pmPrice=quote.get("price"), pmChange=quote.get("change"))
        return sorted(instruments.values(), key=lambda item: item["identifier"])

    def watch(self, user_id, identifier, remove=False):
        identifier = identifier_value(identifier)
        if identifier in CASH_CURRENCIES:
            raise ValueError("Les liquidités ne sont pas un instrument coté.")
        item = next((entry for entry in self.instruments(user_id, include_hidden=True) if entry["identifier"] == identifier), None)
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if remove:
                if item and any(source in item["sources"] for source in ("Réel", "Virtuel")):
                    db.execute("INSERT OR IGNORE INTO trading_hidden VALUES (?,?)", (user_id, identifier))
                db.execute("DELETE FROM trading_watchlist WHERE user_id=? AND identifier=?", (user_id, identifier))
            else:
                db.execute("DELETE FROM trading_hidden WHERE user_id=? AND identifier=?", (user_id, identifier))
                if not item:
                    if db.execute("SELECT COUNT(*) FROM trading_watchlist WHERE user_id=?", (user_id,)).fetchone()[0] >= 100:
                        raise ValueError("Limite de 100 instruments ajoutés à la liste.")
                    db.execute("INSERT OR IGNORE INTO trading_watchlist VALUES (?,?)", (user_id, identifier))
        return identifier

    def snapshot(self, identifier, interval, refresh_after):
        lock = self.locks[hash((identifier, interval)) % len(self.locks)]
        with lock, closing(self.connect()) as db:
            row = db.execute("SELECT * FROM trading_history WHERE identifier=? AND interval=?", (identifier, interval)).fetchone()
            now = int(time.time())
            previous_meta = json.loads(row["metadata"]) if row and row["metadata"] else {}
            needs_summary = interval == "1h" and previous_meta and (
                "change" not in previous_meta or "extendedWindows" not in previous_meta
            )
            if interval == "1h":
                if any(window["start"] <= now < window["end"] for window in previous_meta.get("extendedWindows", [])):
                    refresh_after = min(refresh_after, 300)
                if row and row["bars"] and market_is_live(json.loads(row["bars"]), now):
                    refresh_after = min(refresh_after, LIVE_REFRESH)
            if row and now - row["attempted_at"] < refresh_after:
                if not needs_summary or row["attempted_at"] != row["updated_at"]:
                    return row
            with db:
                db.execute("INSERT INTO trading_history(identifier,interval,attempted_at) VALUES (?,?,?) "
                           "ON CONFLICT(identifier,interval) DO UPDATE SET attempted_at=excluded.attempted_at",
                           (identifier, interval, now))
            try:
                with self.provider_slots:
                    symbol = self.resolve(identifier)
                    market = self.fetch_market(symbol, interval, row["updated_at"] if row else None)
                    bars, meta = extract_bars(market, "1h" if interval == "1h-archive" else interval)
                if row and row["bars"] and interval in {"1h", "1h-archive"}:
                    before = previous_meta
                    if (before["symbol"], before["currency"]) == (meta["symbol"], meta["currency"]):
                        # A quote kept from an earlier response is obsolete: it must not become a candle.
                        combined = {bar[0]: bar for bar in json.loads(row["bars"]) if not is_live_point(bar)}
                        combined.update((bar[0], bar) for bar in bars)
                        oldest = now - 10*366*24*HOUR
                        bars = sorted((bar for bar in combined.values() if bar[0] >= oldest), key=lambda bar: bar[0])
                if interval == "1h":
                    meta.update(session_change(bars, meta))
                    meta["extendedQuote"] = extended_quote(bars, meta, now)
                    logo_checked = previous_meta.get("logoChecked", 0)
                    if self.refresh_logo and now - logo_checked >= 24*HOUR:
                        try:
                            self.refresh_logo(identifier, meta["symbol"] or symbol)
                        except OSError as error:
                            logging.info("Logo %s : %s", identifier, error)
                        logo_checked = now
                    meta["logoChecked"] = logo_checked
                with db:
                    db.execute("UPDATE trading_history SET updated_at=?,metadata=?,bars=? WHERE identifier=? AND interval=?",
                               (now, json.dumps(meta), json.dumps(bars, separators=(",", ":")), identifier, interval))
            except Exception as error:
                logging.info("Cotation %s (%s) : %s", identifier, interval, error)
            return db.execute("SELECT * FROM trading_history WHERE identifier=? AND interval=?", (identifier, interval)).fetchone()

    def history(self, user_id, identifier, period, include_extended=True, archive=False, trend=False):
        identifier = identifier_value(identifier)
        if period not in PERIODS:
            raise ValueError("Période inconnue.")
        item = next((item for item in self.instruments(user_id) if item["identifier"] == identifier), None)
        if not item:
            raise ValueError("Cet instrument ne figure pas dans votre liste.")
        interval = PERIODS[period]
        row = self.snapshot(identifier, interval, HOUR if interval == "1h" else 24*HOUR)
        if not row["bars"] and interval == "1h":
            interval = "1d"
            row = self.snapshot(identifier, interval, 24*HOUR)
        if not row["bars"]:
            return {"identifier": identifier, "bars": [], "interval": interval}
        bars = json.loads(row["bars"])
        meta = json.loads(row["metadata"])
        daily_prefix = []
        archive_loaded = False
        hourly_archive = None
        if archive and interval == "1h":
            with ThreadPoolExecutor(max_workers=2) as pool:
                hourly = pool.submit(self.snapshot, identifier, "1h-archive", 7*24*HOUR)
                daily = pool.submit(self.snapshot, identifier, "1d", 24*HOUR)
                hourly_archive, daily = hourly.result(), daily.result()
            combined = {bar[0]: bar for bar in self.compatible_bars(hourly_archive, meta)}
            combined.update((bar[0], bar) for bar in bars)
            bars = sorted(combined.values(), key=lambda bar: bar[0])
            zone = exchange_zone(meta)
            first_day = datetime.fromtimestamp(bars[0][0], zone).date()
            daily_prefix = [bar for bar in self.compatible_bars(daily, meta)
                            if datetime.fromtimestamp(bar[0], zone).date() < first_day]
            archive_loaded = bool(hourly_archive["bars"] or daily["bars"])
        has_extended = interval == "1h" and any(bar[6] for bar in bars)
        if interval == "1h" and not include_extended:
            bars = [bar for bar in bars if not bar[6]]
        if daily_prefix:
            bars = [bar + ["1d"] for bar in daily_prefix] + bars
        trend_hours = None
        if trend:
            recent = row if interval == "1h" else self.snapshot(identifier, "1h", HOUR)
            archived = hourly_archive or self.snapshot(identifier, "1h-archive", 7*24*HOUR)
            hours = {bar[0]: bar[4] for bar in self.compatible_bars(archived, meta) if not bar[6]}
            hours.update((bar[0], bar[4]) for bar in self.compatible_bars(recent, meta) if not bar[6])
            trend_hours = sorted(hours.items())
        return {**item, **meta, "name": item["name"] or meta["name"], "bars": bars, "interval": interval,
                "trendHours": trend_hours,
                "updatedAt": row["updated_at"], "hasExtended": has_extended,
                "archiveLoaded": archive_loaded, "dailyPrefix": bool(daily_prefix),
                "change": item.get("change") if interval == "1d" else meta.get("change"),
                "changePercent": item.get("changePercent") if interval == "1d" else meta.get("changePercent"),
                "stale": row["attempted_at"] > row["updated_at"]}

    @staticmethod
    def compatible_bars(row, metadata):
        if not row["bars"]:
            return []
        cached = json.loads(row["metadata"])
        if (cached["symbol"], cached["currency"]) != (metadata["symbol"], metadata["currency"]):
            return []
        return json.loads(row["bars"])

    def run(self):
        def refresh():
            for interval, delay in (("1h", HOUR), ("1d", 24*HOUR)):
                with ThreadPoolExecutor(max_workers=4) as pool:
                    list(pool.map(lambda identifier: self.snapshot(identifier, interval, delay), sorted(ids)))

        while True:
            started = time.monotonic()
            try:
                with closing(self.connect()) as db:
                    users = [row["id"] for row in db.execute("SELECT id FROM users ")]
                items = [item for user in users for item in self.instruments(user)]
                ids = {item["identifier"] for item in items}
                try:
                    self.refresh_quotes({item["symbol"] for item in items if item.get("symbol")})
                except Exception as error:
                    logging.warning("Cours hors séance indisponibles : %s", error)
                refresh()
            except Exception:
                logging.exception("Actualisation de la liste de cotations")
            time.sleep(max(1, LIVE_REFRESH - (time.monotonic()-started)))
