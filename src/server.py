#!/usr/bin/env python3
import csv
import calendar
from collections import defaultdict
import hashlib
import hmac
import http.cookiejar
import io
import json
import math
import os
import re
import secrets
import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, Request, build_opener, urlopen
from account import SCHEMA as ACCOUNT_SCHEMA, AccountService, migrate as migrate_account
from news import SCHEMA as NEWS_SCHEMA, NewsService, migrate as migrate_news
from paper import CASH_CURRENCIES, CASH_IDS, PAPER_SCHEMA, PaperService, compare_many, compare_series, identifier_value, positive_number, migrate_paper
import backup
import envelopes
import private_assets
from view_state import SCHEMA as VIEW_SCHEMA, ViewStateService
from contextlib import closing
from trading import SCHEMA as TRADING_SCHEMA, TradingService
from trading_workspace import SCHEMA as WORKSPACE_SCHEMA, TradingWorkspace
from variations import market_variations, pack_market_history

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
try:
    APP_VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8")).get("version", "")
except (OSError, ValueError):
    APP_VERSION = ""
DATA = ROOT.parent / "data"
DEFAULT_CSV = DATA / "demo.csv"
DIVIDENDS_CSV = DATA / "dividends.csv"
IMPORTS = DATA / "imports"
STATE = ROOT / "state"
DB_PATH = STATE / "freenary.sqlite3"
PORT = int(os.environ.get("PORT", "4173"))
SESSION_COOKIE = "freenary_session"
SESSION_SECONDS = 30 * 24 * 60 * 60
MAX_UPLOAD = 2 * 1024 * 1024
BACKUP_UPLOAD = 100 * 1000 * 1000
CACHE_SECONDS = 5 * 60     # older quotes are served at once and refreshed in the background
CACHE_EXPIRED = 15 * 60    # older than this, the page waits for current quotes (a live market must show today)
CACHE = {}
CACHE_LOCK = threading.Lock()
HISTORY_LOCKS = {}
RESOLUTION_CACHE = {}
ALPHA_VANTAGE_KEY = os.environ.get("ALPHA_VANTAGE_API_KEY", "").strip()
YAHOO_JAR = http.cookiejar.CookieJar()
YAHOO_OPENER = build_opener(HTTPCookieProcessor(YAHOO_JAR))
YAHOO_CRUMB = None
YAHOO_LOCK = threading.Lock()

DEFAULT_GROUP = "CTO Général"
DEFAULT_SECTOR = "Actions générales"
SYMBOL_OVERRIDES = {
    "YDX": "NBIS", "2DG": "2DG.F", "X1B": "X1B.F", "PNG": "PNG.V",
    "QS0004033864": "0P0000XO1E.F", "QS0004034789": "0P0001CW7D.F",
    "QS0004036743": "0P0001KBQZ.F", "QS0004038475": "0P0001QJZ5.F",
}
NAME_OVERRIDES = {"FY0000122549": "Actionnariat Naval Group"}
ICON_DOMAINS = {
    "FR0011871110": "amundietf.fr", "YDX": "nebius.com", "2DG": "sivers-semiconductors.com",
    "X1B": "haffner-energy.com", "MRVL": "marvell.com", "PNG": "krakenrobotics.com",
    "AVGO": "broadcom.com", "AAOI": "ao-inc.com", "IE000U9J8HX9": "am.jpmorgan.com",
    "IE000T8QD852": "yieldmaxetfs.com", "IE00BMC38736": "vaneck.com",
    "FY0000122549": "natixis.com",
}


def db_connect():
    connection = sqlite3.connect(DB_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    return connection


def init_state():
    STATE.mkdir(parents=True, exist_ok=True)
    IMPORTS.mkdir(parents=True, exist_ok=True)
    with db_connect() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
                salt BLOB NOT NULL, password_hash BLOB NOT NULL, created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL,
                expires_at INTEGER NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id)
            );
            CREATE TABLE IF NOT EXISTS portfolios (
                user_id INTEGER PRIMARY KEY, csv_text TEXT NOT NULL,
                filename TEXT NOT NULL, updated_at INTEGER NOT NULL,
                FOREIGN KEY(user_id) REFERENCES users(id)
            );
            CREATE TABLE IF NOT EXISTS portfolio_snapshots (
                user_id INTEGER NOT NULL, recorded_at INTEGER NOT NULL,
                value REAL NOT NULL, PRIMARY KEY(user_id, recorded_at),
                FOREIGN KEY(user_id) REFERENCES users(id)
            );
            CREATE TABLE IF NOT EXISTS asset_snapshots (
                user_id INTEGER NOT NULL, asset_key TEXT NOT NULL,
                recorded_at INTEGER NOT NULL, value REAL NOT NULL,
                PRIMARY KEY(user_id, asset_key, recorded_at),
                FOREIGN KEY(user_id) REFERENCES users(id)
            );
            CREATE TABLE IF NOT EXISTS real_trades (
                id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
                identifier TEXT NOT NULL, name TEXT NOT NULL, group_name TEXT NOT NULL,
                side TEXT NOT NULL, shares REAL NOT NULL, price REAL NOT NULL,
                currency TEXT NOT NULL DEFAULT 'EUR', original_price REAL NOT NULL,
                fx_rate REAL NOT NULL DEFAULT 1, recorded_at INTEGER NOT NULL
            );
        """)
        db.executescript(PAPER_SCHEMA)
        db.executescript(TRADING_SCHEMA)
        db.executescript(WORKSPACE_SCHEMA)
        db.executescript(NEWS_SCHEMA)
        db.executescript(ACCOUNT_SCHEMA)
        db.executescript(VIEW_SCHEMA)
        db.executescript(envelopes.SCHEMA)
        db.executescript(private_assets.SCHEMA)
        envelopes.migrate(db, lambda uid: csv_groups((db.execute("SELECT csv_text FROM portfolios WHERE user_id=?", (uid,)).fetchone() or [""])[0]))
        migrate_account(db)
        migrate_news(db)
        migrate_paper(db)
        test_user = db.execute("SELECT id FROM users WHERE email='user'").fetchone()
        if not test_user:
            salt = secrets.token_bytes(16)
            db.execute("INSERT INTO users(name,email,salt,password_hash,created_at) VALUES(?,?,?,?,?)",
                       ("Test", "user", salt, password_digest("user", salt), int(time.time())))


def password_digest(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 310_000)


def fetch_json(url):
    request = Request(url, headers={"User-Agent": "Mozilla/5.0 Freenary/2.0", "Accept": "application/json"})
    with urlopen(request, timeout=8) as response:
        return json.load(response)


def chart(symbol, range_name="2y", interval="1d", events="div", extended=False):
    url = (
        "https://query1.finance.yahoo.com/v8/finance/chart/" + quote(symbol, safe="")
        + f"?range={range_name}&interval={interval}&includePrePost={str(extended).lower()}&events={events}"
    )
    payload = fetch_json(url)
    result = ((payload.get("chart") or {}).get("result") or [None])[0]
    if not result:
        error = (payload.get("chart") or {}).get("error") or {}
        raise RuntimeError(error.get("description") or f"aucune cotation pour {symbol}")
    return result


def yahoo_search(identifier):
    url = "https://query1.finance.yahoo.com/v1/finance/search?q=" + quote(identifier) + "&quotesCount=8&newsCount=0"
    quotes = fetch_json(url).get("quotes") or []
    return [item for item in quotes if item.get("symbol") and item.get("quoteType") in {"EQUITY", "ETF", "MUTUALFUND"}]


def yahoo_session_get(url):
    """GET a Yahoo endpoint that wants the session cookie and its crumb."""
    global YAHOO_CRUMB
    agent = {"User-Agent": "Mozilla/5.0"}  # the crumb is plain text: asking for JSON gets a 406
    for attempt in (1, 2):
        with YAHOO_LOCK:
            if not YAHOO_CRUMB:
                try:
                    YAHOO_OPENER.open(Request("https://fc.yahoo.com", headers=agent), timeout=8).close()
                except HTTPError:
                    pass  # this page answers 404 and sets the cookie all the same
                request = Request("https://query1.finance.yahoo.com/v1/test/getcrumb", headers=agent)
                with YAHOO_OPENER.open(request, timeout=8) as response:
                    YAHOO_CRUMB = response.read().decode().strip()
            crumb = YAHOO_CRUMB
        try:
            with YAHOO_OPENER.open(Request(url + "&crumb=" + quote(crumb), headers=agent), timeout=8) as response:
                return json.load(response)
        except HTTPError as error:
            if error.code != 401 or attempt == 2:
                raise
            YAHOO_CRUMB = None  # the session expired: open a new one


def yahoo_quotes(symbols):
    payload = yahoo_session_get("https://query1.finance.yahoo.com/v7/finance/quote?symbols=" + quote(",".join(symbols), safe=","))
    return (payload.get("quoteResponse") or {}).get("result") or []


def future_dividend(identifier, symbol, market):
    now = int(time.time())
    today = datetime.now().date().isoformat()
    if DIVIDENDS_CSV.exists():
        try:
            with DIVIDENDS_CSV.open(encoding="utf-8-sig", newline="") as stream:
                rows = [row for row in csv.DictReader(stream, delimiter=";")
                        if row.get("identifier") == identifier and row.get("payment_date", "") >= today]
            if rows:
                item = sorted(rows, key=lambda row: row["payment_date"])[0]
                return {"date": item["payment_date"], "amount": float(item["amount"]),
                        "currency": item["currency"], "source": item["source_name"],
                        "sourceUrl": item["source_url"]}
        except (OSError, ValueError, KeyError):
            pass
    if ALPHA_VANTAGE_KEY and symbol and not symbol.startswith("0P"):
        try:
            url = ("https://www.alphavantage.co/query?function=DIVIDENDS&symbol=" + quote(symbol)
                   + "&apikey=" + quote(ALPHA_VANTAGE_KEY))
            rows = fetch_json(url).get("data") or []
            future = []
            for row in rows:
                date = row.get("payment_date") or row.get("ex_dividend_date")
                if date and date >= datetime.now().date().isoformat():
                    future.append(row)
            if future:
                item = sorted(future, key=lambda row: row.get("payment_date") or row.get("ex_dividend_date"))[0]
                return {"date": item.get("payment_date") or item.get("ex_dividend_date"),
                        "amount": float(item.get("amount") or 0), "currency": None,
                        "source": "Alpha Vantage", "sourceUrl": "https://www.alphavantage.co/documentation/"}
        except Exception:
            pass
    return None


def lei_name(lei):
    if not lei or lei.upper() == "NONE":
        return None
    try:
        payload = fetch_json("https://api.gleif.org/api/v1/lei-records/" + quote(lei))
        entity = (((payload.get("data") or {}).get("attributes") or {}).get("entity") or {})
        return ((entity.get("legalName") or {}).get("name"))
    except Exception:
        return None


def clean_row(raw):
    row = {str(key or "").strip().lower(): str(value or "").strip() for key, value in raw.items() if key}
    identifier = row.get("isin") or row.get("indicatif") or row.get("identifier") or ""
    return {
        "identifier": identifier.strip(),
        "group": (row.get("groups_name") or row.get("group_name") or row.get("group") or "").strip(),
        "shares": (row.get("total_share") or row.get("share") or row.get("shares") or "").strip(),
        "pru": row.get("pru", "").strip(), "pru_eur": row.get("pru_eur", ""), "lei": row.get("lei", "").strip(),
        "symbol": row.get("symbol", "").strip(), "name": row.get("name", "").strip(),
        "sector": row.get("sector", "").strip(), "currency": row.get("currency", "").strip(),
        "current_price": row.get("current_price", "").strip(), "icon_domain": row.get("icon_domain", "").strip(),
        "dividends_ratio": row.get("dividends_ratio", "").strip(),
        "dividends_payout_per_share": row.get("dividends_payout_per_share", "").strip(),
    }


def parse_csv_text(text):
    sample = text.lstrip("\ufeff")
    try:
        dialect = csv.Sniffer().sniff(sample[:4096], delimiters=";,\t")
    except csv.Error:
        dialect = csv.excel
        dialect.delimiter = ";"
    rows = [clean_row(row) for row in csv.DictReader(io.StringIO(sample), dialect=dialect)]
    errors = []
    for index, row in enumerate(rows, 2):
        if not row["identifier"]:
            errors.append(f"ligne {index}: identifiant ISIN/ticker manquant")
        if not row["group"]:
            errors.append(f"ligne {index}: groups_name manquant")
        try:
            if float(row["shares"].replace(",", ".")) < 0:
                raise ValueError
        except ValueError:
            errors.append(f"ligne {index}: quantité invalide ({row['shares'] or 'vide'})")
        if row["identifier"] not in CASH_CURRENCIES and not row["pru"]:
            errors.append(f"ligne {index}: PRU manquant")
        ratio, payout = row["dividends_ratio"], row["dividends_payout_per_share"]
        if bool(ratio) != bool(payout):
            errors.append(f"ligne {index}: dividends_ratio et dividends_payout_per_share doivent être renseignés ensemble")
        if ratio and payout:
            try:
                parsed_ratio = int(ratio)
                parsed_payout, _ = parse_money(payout)
                if parsed_ratio == 0 and parsed_payout == 0:
                    continue
                if str(parsed_ratio) != ratio or not 1 <= parsed_ratio <= 12:
                    raise ValueError
                if parsed_payout <= 0:
                    raise ValueError
            except ValueError:
                errors.append(f"ligne {index}: estimation de dividende invalide (ratio entier de 1 à 12 et montant positif requis)")
    if not rows:
        errors.append("le fichier ne contient aucune position")
    return rows, errors


def read_rows(path):
    rows, errors = parse_csv_text(path.read_text(encoding="utf-8-sig"))
    if errors and not (not rows and errors == ["le fichier ne contient aucune position"]):
        raise ValueError("; ".join(errors))
    return rows


def parse_money(raw):
    raw = str(raw or "0")
    if raw.upper() == "NONE":
        return 0.0, "EUR"
    chars = "".join(char for char in raw if char.isdigit() or char in ",.-")
    value = float(chars.replace(",", ".") or 0)
    currency = "USD" if "$" in raw else "GBP" if "£" in raw else "SEK" if "KR" in raw.upper() else "EUR"
    return value, currency


def add_months(date, months):
    month_index = date.year * 12 + date.month - 1 + months
    year, month = divmod(month_index, 12)
    month += 1
    return date.replace(year=year, month=month, day=min(date.day, calendar.monthrange(year, month)[1]))


def estimated_dividends(row, after=None, count=None):
    """Build the next twelve months from explicit CSV assumptions, never market facts."""
    if not row["dividends_ratio"] or not row["dividends_payout_per_share"]:
        return []
    ratio = int(row["dividends_ratio"])
    amount, currency = parse_money(row["dividends_payout_per_share"])
    if ratio == 0 and amount == 0:
        return []
    today = datetime.now().date()
    if after:
        anchor = datetime.fromisoformat(after).date()
        wanted = ratio - 1 if count is None else count
        dates = [add_months(anchor, max(1, round(index * 12 / ratio))) for index in range(1, wanted + 1)]
        return [{"date": date.isoformat(), "amount": amount, "currency": currency,
                 "source": f"Estimation CSV ({ratio}/an)", "sourceUrl": None, "estimated": True}
                for date in dates]
    candidates = []
    for year in (today.year, today.year + 1, today.year + 2):
        for payment_index in range(1, ratio + 1):
            month = max(1, min(12, round(payment_index * 12 / ratio)))
            day = calendar.monthrange(year, month)[1]
            date = datetime(year, month, day).date()
            if date >= today:
                candidates.append(date)
    return [{"date": date.isoformat(), "amount": amount, "currency": currency,
             "source": f"Estimation CSV ({ratio}/an)", "sourceUrl": None, "estimated": True}
            for date in sorted(set(candidates))[:ratio]]


def infer_sector(name, supplied=""):
    if supplied:
        return supplied
    value = name.lower()
    if any(word in value for word in ("semiconductor", "nasdaq", "tech", "marvell", "broadcom", "opto")):
        return "Technologie"
    if any(word in value for word in ("energy", "énergie")):
        return "Énergie"
    if any(word in value for word in ("monétaire", "liquid")):
        return "Liquidités"
    if any(word in value for word in ("emploi", "solidaire")):
        return "Économie sociale"
    return DEFAULT_SECTOR


def resolve_asset(row):
    identifier = row["identifier"]
    if identifier in CASH_CURRENCIES:
        currency = CASH_CURRENCIES[identifier]
        return {"symbol": currency, "name": f"Liquidités ({currency})" if currency != "EUR" else "Liquidités", "sector": "Liquidités"}
    if row["symbol"] and row["name"]:
        return {"symbol": row["symbol"], "name": row["name"], "sector": infer_sector(row["name"], row["sector"])}
    key = (identifier, row["lei"], row["symbol"])
    if key in RESOLUTION_CACHE:
        cached = RESOLUTION_CACHE[key]
        return {**cached, "name": row["name"] or cached["name"],
                "sector": row["sector"] or cached["sector"]}
    symbol = row["symbol"] or SYMBOL_OVERRIDES.get(identifier)
    match = None
    try:
        query = symbol or identifier
        results = yahoo_search(query)
        if results:
            # A bare ticker means that ticker on some exchange: "LQQ" is LQQ.PA, not the first hit LQQ3.L.
            match = (next((item for item in results if item["symbol"].upper() == query.upper()), None)
                     or next((item for item in results if item["symbol"].split(".")[0].upper() == query.upper()), results[0]))
            symbol = symbol or match["symbol"]
    except Exception:
        pass
    name = (match or {}).get("longname") or (match or {}).get("shortname")
    name = name or lei_name(row["lei"]) or NAME_OVERRIDES.get(identifier) or identifier
    result = {"symbol": symbol, "name": name,
              "sector": infer_sector(name, (match or {}).get("sector", ""))}
    RESOLUTION_CACHE[key] = result
    return {**result, "name": row["name"] or result["name"],
            "sector": row["sector"] or result["sector"]}


def market_with_recent(symbol, *args):
    """The daily series of a symbol, plus a few days of intraday bars (current session and true previous close)."""
    market = chart(symbol, *args)
    if market.get("timestamp"):
        try:
            market["recent"] = chart(symbol, "5d", "30m", "")
        except Exception:
            pass
    return market


def fetch_asset_market(args):
    row, index, *rest = args
    private = (rest[0] if rest else {}).get(row["identifier"])
    if private:
        # A private ISIN is never looked up: its price is the one the user typed (EUR), its name the one he gave.
        return {"row": row, "index": index, "private": True,
                "resolved": {"symbol": "Privé", "name": private["name"], "sector": infer_sector(private["name"], row["sector"])},
                "market": None, "fallback": private["price"], "fallbackCurrency": "EUR", "issue": None,
                "futureDividend": None, "priceUpdatedAt": private["updated_at"]}
    resolved = resolve_asset(row)
    fallback, fallback_currency = parse_money(row["current_price"]) if row["current_price"] else (None, parse_money(row["pru"])[1])
    market, issue = None, None
    if row["identifier"] in CASH_CURRENCIES:
        pass
    elif resolved["symbol"]:
        try:
            market = market_with_recent(resolved["symbol"])
        except Exception as error:
            issue = f"cotation indisponible pour {resolved['symbol']}: {error}"
    else:
        issue = "symbole de marché ou valeur liquidative publique manquant"
    dividend = future_dividend(row["identifier"], resolved["symbol"], market)
    return {"row": row, "index": index, "resolved": resolved, "market": market,
            "fallback": fallback, "fallbackCurrency": row["currency"] or fallback_currency,
            "issue": issue, "futureDividend": dividend}


def fx_rates(currencies):
    rates = {"EUR": 1.0}

    def one(currency):
        lookup = "GBP" if currency == "GBp" else currency
        factor = 0.01 if currency == "GBp" else 1.0
        try:
            result = chart(f"{lookup}EUR=X", "5d", "1d", "")
            return currency, float((result.get("meta") or {}).get("regularMarketPrice")) * factor
        except Exception:
            return currency, {"USD": .86, "GBP": 1.15, "GBp": .0115, "CAD": .62, "SEK": .091, "CHF": 1.07}.get(currency, 1.0)

    wanted = sorted(set(currencies) - {"EUR", ""})
    with ThreadPoolExecutor(max_workers=max(1, len(wanted))) as pool:
        for currency, rate in pool.map(one, wanted):
            rates[currency] = rate
    return rates


# Company logos. Downloaded files live in state/icons (a persistent volume: files written inside the container
# are lost at every deploy); the few shipped with the image stay in public/icons as a fallback.
ISSUER_DOMAINS = (
    ("mirova", "mirova.com"), ("amundi", "amundi.com"), ("lyxor", "amundi.com"), ("ishares", "ishares.com"), ("vaneck", "vaneck.com"),
    ("bnpp", "bnpparibas.com"), ("bnp paribas", "bnpparibas.com"), ("jpmorgan", "jpmorgan.com"), ("yieldmax", "yieldmaxetfs.com"),
    ("he-ym", "yieldmaxetfs.com"), ("xtrackers", "dws.com"), ("spdr", "ssga.com"), ("wisdomtree", "wisdomtree.eu"),
    ("invesco", "invesco.com"), ("vanguard", "vanguard.com"), ("anthropic", "anthropic.com"), ("openai", "openai.com"),
    ("space exploration", "spacex.com"), ("spacex", "spacex.com"), ("21shares", "21shares.com"), ("coinshares", "coinshares.com"),
)
ICON_RETRY_SECONDS = 6 * 3600
ICON_ATTEMPTS = {}


def icons_dir():
    return STATE / "icons"


def icon_file(identifier):
    """The saved logo of an identifier, if any (downloaded one first, then the one shipped with the image)."""
    for folder in (icons_dir(), PUBLIC / "icons"):
        target = folder / f"{identifier}.png"
        if target.exists():
            return target
    return None


def issuer_domain(name):
    lowered = str(name or "").lower()
    return next((domain for keyword, domain in ISSUER_DOMAINS if keyword in lowered), "")


def ensure_icon(identifier, symbol, domain, name=None):
    """Find and keep the logo of an identifier. Sources, in order: the stock-logo service by symbol, then by the
    ticker without its exchange suffix (ASML.AS → ASML), then the favicon of the company or fund issuer's site."""
    if icon_file(identifier):
        return True
    target = icons_dir() / f"{identifier}.png"
    urls = []
    if symbol and symbol not in {"—", "EUR"}:
        base = symbol.split(".")[0]
        for candidate in dict.fromkeys([symbol, base]):
            urls.append("https://financialmodelingprep.com/image-stock/" + quote(candidate, safe="") + ".png")
    domain = domain or issuer_domain(name)
    if domain:
        urls.append("https://www.google.com/s2/favicons?domain_url=https%3A%2F%2Fwww." + quote(domain) + "&sz=128")
    for url in urls:
        try:
            request = Request(url, headers={"User-Agent": "Mozilla/5.0 Freenary/2.0"})
            with urlopen(request, timeout=8) as response:
                data = response.read()
            if len(data) >= 100:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
                return True
        except Exception:
            continue
    return False


def fetch_missing_icons(items):
    """items: [(identifier, symbol, name)]. Looks up every logo not saved yet, one retry per ICON_RETRY_SECONDS."""
    found = 0
    for identifier, symbol, name in items:
        if not identifier or icon_file(identifier):
            continue
        now = time.time()
        if now - ICON_ATTEMPTS.get(identifier, 0) < ICON_RETRY_SECONDS:
            continue
        ICON_ATTEMPTS[identifier] = now
        found += bool(ensure_icon(identifier, symbol, ICON_DOMAINS.get(identifier, ""), name))
    return found


def virtual_icon_items():
    """Every virtual position of every user, with the symbol of its last quote."""
    with db_connect() as connection:
        rows = connection.execute(
            "SELECT DISTINCT p.identifier,q.symbol,p.name FROM paper_positions p "
            "LEFT JOIN paper_quotes q ON q.user_id=p.user_id AND q.identifier=p.identifier").fetchall()
    return [(row["identifier"], row["symbol"] or row["identifier"], row["name"]) for row in rows]


def backfill_icons():
    """At startup: fetch the logos of the virtual positions that have none (the real ones follow their quotes)."""
    try:
        fetch_missing_icons(virtual_icon_items())
    except Exception:
        pass


def cost_basis_eur(row, pru, currency, rates):
    try:
        fixed = float(row.get("pru_eur", ""))
        if math.isfinite(fixed) and fixed >= 0:
            return fixed
    except (TypeError, ValueError):
        pass
    return pru * rates.get(currency, 1.0)


def finish_asset(item, rates):
    row, index, resolved, market = item["row"], item["index"], item["resolved"], item["market"]
    is_cash = row["identifier"] in CASH_CURRENCIES
    meta = (market or {}).get("meta") or {}
    currency = CASH_CURRENCIES[row["identifier"]] if is_cash else meta.get("currency") or item["fallbackCurrency"]
    market_price = meta.get("regularMarketPrice")
    price = 1.0 if is_cash else float(market_price) if market_price is not None else item["fallback"]
    shares = float(row["shares"].replace(",", "."))
    rate = rates.get(currency, 1.0)
    usd_rate = rates.get("USD", .86) or .86
    pru, pru_currency = parse_money(row["pru"])
    pru_eur = None if is_cash else cost_basis_eur(row, pru, pru_currency, rates)
    pru_usd = None if pru_eur is None else pru_eur / usd_rate
    price_eur = price * rate if price is not None else None
    price_usd = price_eur / usd_rate if price_eur is not None else None
    value = shares * price * rate if price is not None else None
    cost = value if is_cash else shares * pru_eur
    total_return = value - cost if value is not None else None
    total_return_percent = total_return / cost * 100 if total_return is not None and cost else None
    events = (((market or {}).get("events") or {}).get("dividends") or {}).values()
    automatic_dividend = item.get("futureDividend")
    if automatic_dividend:
        # A provider often exposes only the next declared payment. Complete the remaining
        # annual cadence from the CSV, anchored after that known payment.
        upcoming = [automatic_dividend] + estimated_dividends(row, after=automatic_dividend["date"])
    else:
        upcoming = estimated_dividends(row)
    upcoming = [{**event, "amountPerShare": event["amount"] * rates.get(event.get("currency") or currency, 1.0)}
                for event in upcoming]
    first_dividend = upcoming[0] if upcoming else None
    icon_domain = row["icon_domain"] or ICON_DOMAINS.get(row["identifier"], "")
    icon_available = False if is_cash or item.get("private") else ensure_icon(row["identifier"], resolved["symbol"], icon_domain, resolved["name"])
    return {
        "id": row["identifier"], "group": row["group"], "shares": shares,
        "assetKey": row["group"] + "|" + row["identifier"],
        "symbol": resolved["symbol"] or "—", "name": resolved["name"], "sector": resolved["sector"],
        "currency": currency, "price": price, "fx": rate,
        "priceEur": price_eur, "priceUsd": price_usd,
        "value": value, "cost": cost,
        "totalReturn": total_return, "totalReturnPercent": total_return_percent,
        "pru": pru, "pruCurrency": pru_currency, "pruDisplay": "—" if is_cash else row["pru"],
        "pruEur": pru_eur, "pruUsd": pru_usd,
        "pruQuote": (pru if pru_currency==currency else pru_eur/rate) if not is_cash and rate else None,
        "pruQuoteCurrency": currency, "pruQuoteConverted": not is_cash and pru_currency!=currency,
        "icon": f"/icons/{row['identifier']}.png", "iconDomain": icon_domain, "iconAvailable": icon_available,
        "dividendPerShare": first_dividend["amountPerShare"] if first_dividend else 0,
        "nextDividendDate": first_dividend["date"] if first_dividend else "-",
        "dividendSource": first_dividend["source"] if first_dividend else None,
        "dividendSourceUrl": first_dividend.get("sourceUrl") if first_dividend else None,
        "upcomingDividends": upcoming,
        "dividends": [{"date": event["date"] * 1000, "amount": event["amount"]} for event in events],
        "isCash": is_cash, "live": bool(market), "issue": item["issue"],
        "isPrivate": bool(item.get("private")), "priceUpdatedAt": item.get("priceUpdatedAt"),
    }


def source_for(user_id):
    imported = IMPORTS / f"user_{user_id}.csv"
    with db_connect() as db:
        saved = db.execute("SELECT csv_text FROM portfolios WHERE user_id=?", (user_id,)).fetchone()
    if saved:
        text = saved["csv_text"]
        # Compare bytes: read_text() would turn CRLF into LF, never match, rewrite the file on every call
        # and so invalidate the portfolio cache (keyed by the file's mtime) each time.
        if not imported.exists() or imported.read_bytes() != text.encode("utf-8"):
            temporary = imported.with_suffix(".tmp")
            temporary.write_text(text, encoding="utf-8", newline="")
            temporary.replace(imported)
        return imported
    with db_connect() as db:
        user = db.execute("SELECT email FROM users WHERE id=?", (user_id,)).fetchone()
    return DEFAULT_CSV if user and user["email"] == "user" else None


def save_import(user_id, text, filename):
    """Replace current holdings while keeping every historical snapshot."""
    target = IMPORTS / f"user_{user_id}.csv"
    temporary = target.with_suffix(".tmp")
    temporary.write_text(text, encoding="utf-8", newline="")
    temporary.replace(target)
    with db_connect() as db:
        db.execute("INSERT INTO portfolios(user_id,csv_text,filename,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET csv_text=excluded.csv_text,filename=excluded.filename,updated_at=excluded.updated_at",
                   (user_id, text, filename[:200], int(time.time())))
        for group in csv_groups(text):  # an imported CSV brings its envelopes
            envelopes.ensure(db, "real", user_id, group)
    return target


EMPTY_PORTFOLIO_CSV = "ISIN;groups_name;total_share;PRU;name;currency\n"


def csv_groups(text):
    """Envelopes named in a portfolio CSV."""
    try:
        return {row["group"].strip() for row in parse_csv_text(text or "")[0] if row["group"].strip()}
    except (ValueError, KeyError):
        return set()


def store_csv(user_id, fields, records, dialect, source_name, db=None, extra=None):
    """Save the edited CSV of the real portfolio (and run extra(db) in the same transaction)."""
    text = serialize_portfolio_csv(fields, records, dialect)
    def write(db):
        db.execute("INSERT INTO portfolios(user_id,csv_text,filename,updated_at) VALUES(?,?,?,?) "
                   "ON CONFLICT(user_id) DO UPDATE SET csv_text=excluded.csv_text,updated_at=excluded.updated_at",
                   (user_id, text, source_name, int(time.time())))
        if extra:
            extra(db)
    if db is not None:
        write(db)
    else:
        with db_connect() as connection:
            write(connection)
    forget_portfolio_cache(user_id)


def forget_portfolio_cache(user_id):
    imported = IMPORTS / f"user_{user_id}.csv"
    with CACHE_LOCK:
        CACHE.pop(str(imported), None)
        CACHE.pop(str(DEFAULT_CSV), None)


def real_cash(fields, records, group):
    """EUR and USD liquidity of one envelope in the CSV."""
    id_key, group_key, shares_key, _, _ = cash_columns(fields)
    totals = {"EUR": 0.0, "USD": 0.0}
    if not (id_key and group_key and shares_key):
        return totals
    for record in records:
        identifier = str(record.get(id_key) or "").strip().upper()
        if identifier in CASH_CURRENCIES and str(record.get(group_key) or "").strip() == group:
            totals[CASH_CURRENCIES[identifier]] += float(str(record.get(shares_key) or "0").replace(",", ".") or 0)
    return totals


def real_deposit(user_id, data):
    amount = positive_number(data.get("amount"), "Montant du versement")
    with portfolio_lock(user_id):
        with db_connect() as db:
            group = envelopes.require(db, "real", user_id, data.get("group"))
        source = source_for(user_id)
        source_name = source.name if source else "portfolio.csv"
        fields, records, dialect = portfolio_csv_records(source.read_text(encoding="utf-8-sig") if source else EMPTY_PORTFOLIO_CSV)
        change_cash_row(fields, records, "LIQUIDITY_EURO", group, amount, add=True)
        with db_connect() as db:
            db.execute("BEGIN IMMEDIATE")
            store_csv(user_id, fields, records, dialect, source_name, db,
                      lambda db: envelopes.record_deposit(db, "real", user_id, group, amount))


def real_envelope(user_id, data):
    action = data.get("action")
    with portfolio_lock(user_id):
        with db_connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if action == "create":
                return envelopes.create(db, "real", user_id, data.get("name"))
            name = envelopes.require(db, "real", user_id, data.get("name"))
            source = source_for(user_id)
            fields, records, dialect = portfolio_csv_records(source.read_text(encoding="utf-8-sig") if source else EMPTY_PORTFOLIO_CSV)
            _, group_key, shares_key, _, _ = cash_columns(fields)
            rows = [r for r in records if group_key and str(r.get(group_key) or "").strip() == name]
            if action == "delete":
                if any(float(str(r.get(shares_key) or "0").replace(",", ".") or 0) > 1e-9 for r in rows):
                    raise ValueError(f"L’enveloppe « {name} » contient encore des positions ou des liquidités : videz-la d’abord.")
                db.execute("DELETE FROM real_envelopes WHERE user_id=? AND name=?", (user_id, name))
                return None
            if action != "rename":
                raise ValueError("Action d’enveloppe inconnue.")
            new = envelopes.envelope_name(data.get("newName"))
            if new != name and any(other.casefold() == new.casefold() and other != name for other in envelopes.names(db, "real", user_id)):
                raise ValueError(f"L’enveloppe « {new} » existe déjà.")
            for record in rows:
                record[group_key] = new
            envelopes.rename_rows(db, "real", user_id, name, new)
            if source is not None:
                store_csv(user_id, fields, records, dialect, source.name, db)
            return new


def day_start_ms():
    return int(datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)


def delete_real_line(user_id, data):
    """Remove a line the user does not want (wrong ISIN, duplicate). Cash is never touched.
    A line that only exists since today was a typing mistake: its operations and its points in the graphs go too.
    An older line keeps its journal and past history; it simply disappears from now on."""
    identifier = str(data.get("identifier") or "").strip().upper()
    group = str(data.get("group") or "").strip()
    if data.get("confirmed") is not True:
        raise ValueError("Veuillez confirmer la suppression.")
    if identifier in CASH_CURRENCIES:
        raise ValueError("Utilisez « Liquidités » pour les soldes en espèces.")
    with portfolio_lock(user_id):
        source = source_for(user_id)
        if source is None:
            raise ValueError("Position réelle introuvable.")
        fields, records, dialect = portfolio_csv_records(source.read_text(encoding="utf-8-sig"))
        kept = [r for r in records if not (clean_row(r)["identifier"] == identifier and clean_row(r)["group"] == group)]
        if len(kept) == len(records):
            raise ValueError("Position réelle introuvable.")
        asset_key = f"{group}|{identifier}"
        with db_connect() as db:
            db.execute("BEGIN IMMEDIATE")
            today = day_start_ms()
            older = db.execute("SELECT 1 FROM asset_snapshots WHERE user_id=? AND asset_key=? AND recorded_at<?", (user_id, asset_key, today)).fetchone() \
                or db.execute("SELECT 1 FROM real_trades WHERE user_id=? AND UPPER(identifier)=? AND group_name=? AND recorded_at<?", (user_id, identifier, group, today)).fetchone()
            if not older:
                db.execute("UPDATE portfolio_snapshots SET value=value-(SELECT a.value FROM asset_snapshots a WHERE a.user_id=portfolio_snapshots.user_id AND a.asset_key=? AND a.recorded_at=portfolio_snapshots.recorded_at) "
                           "WHERE user_id=? AND recorded_at IN (SELECT recorded_at FROM asset_snapshots WHERE user_id=? AND asset_key=?)", (asset_key, user_id, user_id, asset_key))
                db.execute("DELETE FROM asset_snapshots WHERE user_id=? AND asset_key=?", (user_id, asset_key))
                db.execute("DELETE FROM real_trades WHERE user_id=? AND UPPER(identifier)=? AND group_name=?", (user_id, identifier, group))
            store_csv(user_id, fields, kept, dialect, source.name, db)


def real_view(user_id, force=False):
    """The real portfolio with its envelopes and deposits (read at each request, not cached)."""
    portfolio = build_portfolio(user_id, force)
    with db_connect() as db:
        deposits = envelopes.deposits(db, "real", user_id)
        names = envelopes.names(db, "real", user_id)
    assets = portfolio.get("assets", [])
    rows = []
    for name in names:
        mine = [a for a in assets if a.get("group") == name]
        rows.append({"name": name, "value": sum(a["value"] for a in mine if a.get("value") is not None),
                     "cash": sum(a["value"] for a in mine if a.get("isCash") and a.get("value") is not None),
                     "cashEur": sum(a["shares"] for a in mine if a.get("isCash") and a.get("currency") == "EUR"),
                     "cashUsd": sum(a["shares"] for a in mine if a.get("isCash") and a.get("currency") == "USD"),
                     "lines": sum(1 for a in mine if not a.get("isCash")),
                     "deposits": sum(d["amount"] for d in deposits if d["group"] == name)})
    return {**portfolio, "envelopes": rows, "deposits": deposits, "depositTotal": sum(d["amount"] for d in deposits)}


def portfolio_csv_records(text):
    try:
        dialect = csv.Sniffer().sniff(text[:4096], delimiters=";,\t")
    except csv.Error:
        dialect = csv.excel()
        dialect.delimiter = ";"
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")), dialect=dialect)
    return list(reader.fieldnames or []), list(reader), dialect


def serialize_portfolio_csv(fields, records, dialect):
    output = io.StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=fields, dialect=dialect, extrasaction="ignore")
    writer.writeheader()
    writer.writerows(records)
    return output.getvalue()


def portfolio_csv_export(user_id):
    with portfolio_lock(user_id):
        source = source_for(user_id)
        text = source.read_text(encoding="utf-8-sig") if source else EMPTY_PORTFOLIO_CSV
        fields, records, dialect = portfolio_csv_records(text)
        active = []
        for record in records:
            row = clean_row(record)
            if row["identifier"] in CASH_CURRENCIES or float(row["shares"].replace(",", ".")) > 0:
                active.append(record)
        return serialize_portfolio_csv(fields, active, dialect)


def remove_real_cash(user_id, data):
    group = str(data.get("group") or "").strip()
    if not group or data.get("confirmed") is not True:
        raise ValueError("Confirmez la suppression de cette ligne de liquidités.")
    amount = positive_number(data.get("shares"), "Montant de la ligne", allow_zero=True)
    with portfolio_lock(user_id):
        source = source_for(user_id)
        if source is None:
            raise ValueError("Ligne de liquidités introuvable.")
        fields, records, dialect = portfolio_csv_records(source.read_text(encoding="utf-8-sig"))
        for index, record in enumerate(records):
            row = clean_row(record)
            if (row["identifier"] in CASH_CURRENCIES and row["group"] == group
                    and float(row["shares"].replace(",", ".")) == amount):
                del records[index]
                break
        else:
            raise ValueError("Cette ligne de liquidités a changé. Actualisez le portefeuille.")
        text = serialize_portfolio_csv(fields, records, dialect)
        with db_connect() as db:
            db.execute(
                "INSERT INTO portfolios(user_id,csv_text,filename,updated_at) VALUES(?,?,?,?) "
                "ON CONFLICT(user_id) DO UPDATE SET csv_text=excluded.csv_text,updated_at=excluded.updated_at",
                (user_id, text, source.name, int(time.time())),
            )
        with CACHE_LOCK:
            CACHE.pop(str(source), None)


def cash_columns(fieldnames):
    def column(*names):
        return next((key for key in fieldnames if key.lower().strip() in names), None)
    return (column("isin", "indicatif", "identifier"), column("groups_name", "group_name", "group"),
            column("total_share", "share", "shares"), column("name"), column("pru"))


def change_cash_row(fieldnames, records, cash_id, group, amount, add=False):
    """Credit (add) or overwrite the liquidity line of one envelope; a zero balance removes the line."""
    id_key, group_key, shares_key, name_key, pru_key = cash_columns(fieldnames)
    if not (id_key and group_key and shares_key):
        raise ValueError("Le CSV ne permet pas d’enregistrer des liquidités.")
    lines = [record for record in records
             if str(record.get(id_key) or "").strip().upper() == cash_id and str(record.get(group_key) or "").strip() == group]
    current = sum(float(str(line.get(shares_key) or "0").replace(",", ".") or 0) for line in lines)
    total = current + amount if add else amount
    for extra in lines[1:]:
        records.remove(extra)
    if lines and total <= 1e-9:
        records.remove(lines[0])
    elif lines:
        lines[0][shares_key] = format(total, ".10f").rstrip("0").rstrip(".")
    elif total > 1e-9:
        target = {key: "" for key in fieldnames}
        target.update({id_key: cash_id, group_key: group, shares_key: format(total, ".10f").rstrip("0").rstrip(".")})
        if name_key:
            target[name_key] = "Liquidités"
        if pru_key:
            target[pru_key] = "NONE"
        records.append(target)


def set_real_cash(user_id, data):
    group = str(data.get("group") or "").strip()[:200]
    currency = data.get("currency", "EUR")
    if not group or currency not in CASH_IDS:
        raise ValueError("Indiquez une enveloppe et une devise (EUR ou USD).")
    amount = positive_number(data.get("amount"), "Montant des liquidités", allow_zero=True)
    with portfolio_lock(user_id):
        with db_connect() as db:
            group = envelopes.require(db, "real", user_id, group)
        source = source_for(user_id)
        source_name = source.name if source else "portfolio.csv"
        text = source.read_text(encoding="utf-8-sig") if source else EMPTY_PORTFOLIO_CSV
        fields, records, dialect = portfolio_csv_records(text)
        change_cash_row(fields, records, CASH_IDS[currency], group, amount)
        with db_connect() as db:
            db.execute(
                "INSERT INTO portfolios(user_id,csv_text,filename,updated_at) VALUES(?,?,?,?) "
                "ON CONFLICT(user_id) DO UPDATE SET csv_text=excluded.csv_text,updated_at=excluded.updated_at",
                (user_id, serialize_portfolio_csv(fields, records, dialect), source_name, int(time.time())),
            )
        with CACHE_LOCK:
            if source:
                CACHE.pop(str(source), None)


def private_trade_data(user_id, data):
    """An operation on a private ISIN: the user gives a name instead of an identifier. The ISIN is created on its first
    operation with the price of that operation as its current price; the site never quotes it afterwards."""
    if data.get("currency", "EUR") != "EUR":
        raise ValueError("ISIN privé : prix en euros.")
    name = private_assets.clean_name(data.get("name") or data.get("identifier"))
    with db_connect() as db:
        existing = private_assets.find_by_name(db, user_id, name)
        if existing is None and data.get("side") != "buy":
            raise ValueError(f"ISIN privé « {name} » introuvable : créez-le par un achat.")
        price = positive_number(data.get("price"), "Prix unitaire", 1e9, allow_zero=True)
        if existing is None and price <= 0:
            raise ValueError("Prix unitaire invalide.")
        identifier = existing or private_assets.ensure(db, user_id, name, price)
    return {**data, "identifier": identifier, "name": name, "currency": "EUR"}


def real_trade(user_id, data):
    if data.get("private"):
        data = private_trade_data(user_id, data)
    identifier = str(data.get("identifier") or "").strip().upper()
    if identifier in CASH_CURRENCIES or not identifier or len(identifier) > 40 or not all(c.isascii() and (c.isalnum() or c in ".^=-") for c in identifier):
        raise ValueError("Indiquez un ticker ou un ISIN valide.")
    group = str(data.get("group") or "").strip()[:200]
    side = data.get("side")
    if side == "buy":
        with db_connect() as db:
            group = envelopes.require(db, "real", user_id, group)
    if not group or side not in ("buy", "sell", "edit"):
        raise ValueError("Indiquez une enveloppe et une opération valide.")
    shares = float(str(data.get("shares") or "").replace(",", "."))
    original_price = float(str(data.get("price", "")).replace(",", "."))
    currency = data.get("currency", "EUR")
    rate = float(str(data.get("fxRate") or "").replace(",", ".")) if currency == "USD" else 1.0
    if currency not in ("EUR", "USD") or not math.isfinite(shares) or shares <= 0 or shares > 1e9:
        raise ValueError("Quantité ou devise invalide.")
    if not math.isfinite(original_price) or original_price < 0 or (side == "buy" and original_price == 0) or original_price > 1e9:
        raise ValueError("Prix par action invalide.")
    if not math.isfinite(rate) or rate <= 0 or rate > 1e6:
        raise ValueError("Taux USD vers EUR invalide.")
    price_eur = original_price * rate
    if price_eur * shares > 1e12:
        raise ValueError("Montant de l’opération trop élevé.")
    with portfolio_lock(user_id):
        source = source_for(user_id)
        source_name = source.name if source else "portfolio.csv"
        text = source.read_text(encoding="utf-8-sig") if source else EMPTY_PORTFOLIO_CSV
        fieldnames, records, dialect = portfolio_csv_records(text)
        def norm(row):
            return {str(k or "").strip().lower(): str(v or "").strip() for k,v in row.items()}
        matches = [r for r in records if (norm(r).get("isin") or norm(r).get("indicatif") or norm(r).get("identifier") or "").upper() == identifier
                   and (norm(r).get("groups_name") or norm(r).get("group_name") or norm(r).get("group") or "") == group]
        sector = " ".join(str(data.get("sector") or "").split())[:80]
        new_group = " ".join(str(data.get("newGroup") or "").split())[:200] or group
        if side == "edit" and new_group != group:
            with db_connect() as db:
                new_group = envelopes.require(db, "real", user_id, new_group)
        if side == "edit" and new_group != group and any(
                (norm(r).get("isin") or norm(r).get("indicatif") or norm(r).get("identifier") or "").upper() == identifier
                and (norm(r).get("groups_name") or norm(r).get("group_name") or norm(r).get("group") or "") == new_group for r in records):
            raise ValueError(f"{identifier} existe déjà dans l’enveloppe « {new_group} ».")
        current_shares = sum(float((norm(r).get("total_share") or norm(r).get("share") or norm(r).get("shares") or "0").replace(",", ".") or 0) for r in matches)
        if side == "sell":
            if data.get("confirmed") is not True:
                raise ValueError("Veuillez confirmer la vente.")
            sell_all = data.get("sellAll") is True
            if sell_all:
                shares = current_shares
            if not matches or shares <= 0 or shares > current_shares:
                raise ValueError("Quantité supérieure à votre position réelle.")
            if price_eur * shares > 1e12:
                raise ValueError("Montant de l’opération trop élevé.")
            remaining = shares
            for record in matches:
                row = norm(record)
                col = next((h for h in fieldnames if h.lower().strip() in ("total_share", "share", "shares")), None)
                qty = float((row.get("total_share") or row.get("share") or row.get("shares") or "0").replace(",", ".") or 0)
                decrement = min(qty, remaining)
                if col: record[col] = format(max(0, qty-decrement), ".10f").rstrip("0").rstrip(".")
                remaining -= decrement
                if remaining <= 1e-10: break
            name = norm(matches[0]).get("name") or str(data.get("name") or identifier)
            # The proceeds stay in the envelope as liquidity, in the currency of the sale.
            change_cash_row(fieldnames, records, CASH_IDS[currency], group, original_price * shares, add=True)
        else:
            if side == "edit":
                if current_shares <= 0:
                    raise ValueError("Position réelle introuvable.")
                name = norm(matches[0]).get("name") or str(data.get("name") or identifier)[:120]
                new_shares, avg_eur = shares, price_eur
                native_pru = f"${original_price:.10f}" if currency == "USD" else f"€{original_price:.10f}"
                if currency == "USD" and not any(key.strip().lower() == "pru_eur" for key in fieldnames):
                    fieldnames.append("pru_eur")
            else:
                name = str(data.get("name") or (norm(matches[0]).get("name") if matches else identifier) or identifier)[:120]
                existing = [clean_row(record) for record in matches]
                price_inputs = [parse_money(row["pru"]) for row in existing]
                old_rates = fx_rates([unit_currency for _, unit_currency in price_inputs])
                cost_eur = sum(float(row["shares"].replace(",", ".")) * cost_basis_eur(row, price, unit_currency, old_rates)
                               for row, (price, unit_currency) in zip(existing, price_inputs))
                new_shares = current_shares + shares
                if new_shares > 1e9:
                    raise ValueError("Quantité totale trop élevée.")
                avg_eur = (cost_eur + price_eur * shares) / new_shares
                native_pru = f"€{avg_eur:.8f}"
                # A purchase is paid with the envelope's liquidity: dollars first for a dollar purchase, then euros.
                cash = real_cash(fieldnames, records, group)
                from_usd = min(cash["USD"], shares * original_price) if currency == "USD" else 0.0
                from_eur = price_eur * shares - from_usd * rate
                if from_eur > cash["EUR"] + 1e-6:
                    raise ValueError(f"Liquidités insuffisantes dans « {group} » ({cash['EUR']:.2f} € disponibles pour {from_eur:.2f} €). Faites d’abord un versement.")
                if from_usd:
                    change_cash_row(fieldnames, records, "LIQUIDITY_USD", group, -from_usd, add=True)
                change_cash_row(fieldnames, records, "LIQUIDITY_EURO", group, -from_eur, add=True)
            for index,record in enumerate(matches):
                if index: records.remove(record)
            if matches:
                target = matches[0]
            else:
                target = {key:"" for key in fieldnames}; records.append(target)
                for key in fieldnames:
                    low=key.lower().strip()
                    if low in ("isin","indicatif","identifier"): target[key]=identifier
                    elif low in ("groups_name","group_name","group"): target[key]=group
                    elif low in ("name",): target[key]=name
                    elif low in ("currency",): target[key]="EUR"
            sector_key = next((key for key in fieldnames if key.lower().strip() == "sector"), None)
            if sector_key is None and sector and (side == "buy" or "sector" in data):
                sector_key = "Sector"
                fieldnames.append(sector_key)
            if sector_key is not None:
                if side == "edit" and "sector" in data:
                    target[sector_key] = sector
                elif side == "buy" and not str(target.get(sector_key) or "").strip():
                    target[sector_key] = sector
            if side == "edit" and new_group != group:
                for key in fieldnames:
                    if key.lower().strip() in ("groups_name","group_name","group"): target[key] = new_group
                group = new_group
            for key in fieldnames:
                low=key.lower().strip()
                if low in ("total_share","share","shares"): target[key]=format(new_shares,".10f").rstrip("0").rstrip(".")
                elif low == "pru": target[key] = native_pru
                elif low == "pru_eur": target[key] = f"{avg_eur:.10f}" if side == "edit" and currency == "USD" else ""
                elif low == "name" and not target.get(key): target[key]=name
        updated_csv = serialize_portfolio_csv(fieldnames, records, dialect)
        with db_connect() as db:
            db.execute("BEGIN IMMEDIATE")
            saved_portfolio = db.execute("SELECT filename FROM portfolios WHERE user_id=?", (user_id,)).fetchone()
            filename = saved_portfolio["filename"] if saved_portfolio else source_name
            db.execute(
                "INSERT INTO portfolios(user_id,csv_text,filename,updated_at) VALUES(?,?,?,?) "
                "ON CONFLICT(user_id) DO UPDATE SET csv_text=excluded.csv_text,updated_at=excluded.updated_at",
                (user_id, updated_csv, filename, int(time.time())),
            )
            db.execute("INSERT INTO real_trades(user_id,identifier,name,group_name,side,shares,price,currency,original_price,fx_rate,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                       (user_id,identifier,name,group,side,shares,price_eur,currency,original_price,rate,int(time.time()*1000)))
        with CACHE_LOCK: CACHE.pop(str(source),None)


def portfolio_lock(user_id):
    with CACHE_LOCK:
        return HISTORY_LOCKS.setdefault(user_id, threading.RLock())


def reset_graph(user_id):
    # Wait for ongoing observations so they cannot restore pre-reset history.
    with portfolio_lock(user_id):
        source = source_for(user_id)
        with db_connect() as db:
            db.execute("DELETE FROM portfolio_snapshots WHERE user_id=?", (user_id,))
            db.execute("DELETE FROM asset_snapshots WHERE user_id=?", (user_id,))
        with CACHE_LOCK:
            CACHE.pop(str(source), None)


REFRESHING = set()


def refresh_in_background(key, task):
    """Run task once in a background thread; a refresh already running for key is not started again."""
    with CACHE_LOCK:
        if key in REFRESHING:
            return
        REFRESHING.add(key)

    def run():
        try:
            task()
        except Exception:
            pass
        finally:
            with CACHE_LOCK:
                REFRESHING.discard(key)
    threading.Thread(target=run, name=f"refresh-{key}", daemon=True).start()


def virtual_portfolio(key, force=False):
    """A virtual portfolio without waiting for quotes: due quotes are fetched in the background."""
    if force:
        return paper_service.portfolio(key, True)
    data = paper_service.portfolio(key, False, fetch=False)
    if data.get("quotesExpired"):
        data = paper_service.portfolio(key, False)  # too old: wait for current quotes
    elif data.get("quotesDue"):
        refresh_in_background(("virtual", key), lambda: paper_service.portfolio(key, False))
    items = [(p["identifier"], p.get("quoteSymbol") or p["identifier"], p.get("name")) for p in data.get("positions", [])]
    if any(identifier and not icon_file(identifier) for identifier, _, _ in items):
        refresh_in_background(("icons", key), lambda: fetch_missing_icons(items))  # a logo missing: look it up now
    return data


def cached_portfolio(user_id):
    """The cached real portfolio, read without waiting for a refresh in progress (None when not cached)."""
    source = source_for(user_id)
    if source is None:
        return None
    with CACHE_LOCK:
        cached = CACHE.get(str(source))
    if not cached or cached["mtime"] != source.stat().st_mtime_ns or time.time() - cached["at"] >= CACHE_EXPIRED:
        return None
    if time.time() - cached["at"] >= CACHE_SECONDS:
        # Stale while revalidate: answer at once, refresh the quotes in the background.
        refresh_in_background(("real", user_id), lambda: build_portfolio(user_id, True))
    return cached["value"]


def build_portfolio(user_id, force=False):
    if not force:
        cached = cached_portfolio(user_id)
        if cached is not None:
            return cached
    with portfolio_lock(user_id):
        return _build_portfolio(user_id, force)


def _build_portfolio(user_id, force=False):
    source = source_for(user_id)
    if source is None:
        return {"assets": [], "value": 0, "cost": 0, "latentGain": 0, "latentGainPercent": 0,
                "dayChange": 0, "cashValue": 0, "series": [],
                "liveCount": 0, "trackedCount": 0, "issues": [], "trades": [],
                "sourceName": "Aucun CSV importé", "updatedAt": int(time.time() * 1000)}
    cache_key, mtime = str(source), source.stat().st_mtime_ns
    with CACHE_LOCK:
        cached = CACHE.get(cache_key)
        if not force and cached and cached["mtime"] == mtime and time.time() - cached["at"] < CACHE_EXPIRED:
            if time.time() - cached["at"] >= CACHE_SECONDS:
                # Stale while revalidate: answer at once, refresh the quotes in the background.
                refresh_in_background(("real", user_id), lambda: build_portfolio(user_id, True))
            return cached["value"]
    rows = [row for row in read_rows(source) if row["identifier"] in CASH_CURRENCIES or float(row["shares"].replace(",", ".")) != 0]
    with ThreadPoolExecutor(max_workers=min(10, max(1, len(rows)))) as pool:
        with db_connect() as db:
            private = private_assets.all_for(db, user_id)
        market_items = list(pool.map(fetch_asset_market, [(row, index, private) for index, row in enumerate(rows)]))
    currencies = ["USD"]
    for item in market_items:
        meta = (item["market"] or {}).get("meta") or {}
        currencies.extend([meta.get("currency") or item["fallbackCurrency"], parse_money(item["row"]["pru"])[1]])
    rates = fx_rates(currencies)
    assets = [finish_asset(item, rates) for item in market_items]
    issues = [{"identifier": asset["id"], "name": asset["name"], "group": asset["group"], "missing": asset["issue"]}
              for asset in assets if asset["issue"]]
    securities = [asset for asset in assets if not asset["isCash"] and not asset["isPrivate"]]  # the tracked ones
    total_value = sum(asset["value"] for asset in assets if asset["value"] is not None)
    recorded_at = int(time.time() * 1000)
    with db_connect() as db:
        # Every uncached market fetch is an app observation. Cached responses never enter this block.
        # A partial total (some quotes failed) would draw a false crash in the history.
        if all(asset["value"] is not None for asset in assets):
            db.execute("INSERT OR REPLACE INTO portfolio_snapshots(user_id,recorded_at,value) VALUES(?,?,?)", (user_id, recorded_at, total_value))
        for asset in assets:
            if asset["value"] is not None:
                db.execute("INSERT OR REPLACE INTO asset_snapshots(user_id,asset_key,recorded_at,value) VALUES(?,?,?,?)",
                           (user_id, asset["assetKey"], recorded_at, asset["value"]))
        snapshots = db.execute("SELECT recorded_at,value FROM portfolio_snapshots WHERE user_id=? ORDER BY recorded_at", (user_id,)).fetchall()
        asset_history = db.execute("SELECT asset_key,recorded_at,value FROM asset_snapshots WHERE user_id=? ORDER BY recorded_at", (user_id,)).fetchall()
    history_by_asset = {}
    for row in asset_history:
        history_by_asset.setdefault(row["asset_key"], []).append(row)
    for asset,item in zip(assets,market_items):
        history = history_by_asset.get(asset["assetKey"], [])
        opened_at=history[0]['recorded_at'] if history else recorded_at
        asset['variations'] = market_variations(pack_market_history(item['market']),asset['shares'],asset['fx'],opened_at,asset['isCash'])
        if asset["value"] is None or not history:
            asset.update(totalChange=None, totalChangePercent=None, dayChange=None, dayChangePercent=None)
            continue
        first_value = history[0]["value"]
        asset["totalChange"] = asset["value"] - first_value
        asset["totalChangePercent"] = asset["totalChange"] / first_value * 100 if first_value else 0
        asset["dayChange"] = asset["variations"]["1d"]["amount"]
        asset["dayChangePercent"] = asset["variations"]["1d"]["percent"]
    account_series = {}
    complete = {row["recorded_at"] for row in snapshots}  # timestamps where every asset was valued
    for row in asset_history:
        if row["recorded_at"] not in complete:
            continue
        group = row["asset_key"].rsplit("|", 1)[0]
        points = account_series.setdefault(group, {})
        points[row["recorded_at"]] = points.get(row["recorded_at"], 0) + row["value"]
    account_series = {group: [{"time": timestamp, "value": value} for timestamp, value in sorted(points.items())]
                      for group, points in account_series.items()}
    total_first = snapshots[0]["value"] if snapshots else total_value
    total_cost = sum(asset["cost"] for asset in assets)
    latent_gain = total_value - total_cost
    response = {
        "assets": assets, "value": total_value,
        "cost": total_cost, "latentGain": latent_gain,
        "latentGainPercent": latent_gain / total_cost * 100 if total_cost else 0,
        "dayChange": sum(a["dayChange"] for a in assets if a["dayChange"] is not None),
        "totalChange": total_value - total_first,
        "cashValue": sum(asset["value"] for asset in assets if asset["isCash"] and asset["value"] is not None),
        "liveCount": sum(1 for asset in securities if asset["live"]), "trackedCount": len(securities),
        "issues": issues, "sourceName": source.name, "updatedAt": int(time.time() * 1000),
        "series": [{"time": row["recorded_at"], "value": row["value"]} for row in snapshots],
        "accountSeries": account_series,
    }
    with db_connect() as db:
        response["trades"] = [dict(row) for row in db.execute(
            "SELECT identifier,name,group_name,side,shares,price,currency,original_price,fx_rate,recorded_at FROM real_trades WHERE user_id=? ORDER BY recorded_at DESC,id DESC",
            (user_id,)).fetchall()]
    for asset in assets:
        asset.pop("live", None)
        asset.pop("issue", None)
    with CACHE_LOCK:
        CACHE[cache_key] = {"at": time.time(), "mtime": mtime, "value": response}
    return response


def paper_quote(identifier):
    identifier = identifier_value(identifier)
    resolved = resolve_asset(clean_row({"identifier": identifier}))
    symbol = resolved.get("symbol") or identifier
    try:
        market = market_with_recent(symbol, "2y", "1d", "")
        meta = market.get("meta") or {}
        price = positive_number(meta.get("regularMarketPrice"), "Cours")
        currency = meta.get("currency")
        if not currency:
            raise ValueError("Devise du cours inconnue")
        rate = 1.0
        if currency != "EUR":
            lookup = "GBP" if currency == "GBp" else currency
            fx = chart(f"{lookup}EUR=X", "5d", "1d", "").get("meta") or {}
            rate = positive_number(fx.get("regularMarketPrice"), "Taux de change")
            if currency == "GBp":
                rate *= .01
        ensure_icon(identifier,symbol,ICON_DOMAINS.get(identifier,''),resolved["name"])
        return {"identifier": symbol, "name": resolved["name"], "priceEur": price*rate, "originalPrice": price, "fxRate": rate,
                "currency": currency, "quotedAt": meta.get("regularMarketTime"),"marketHistory":pack_market_history(market)}
    except Exception:
        raise ValueError("Cotation indisponible. Vous pouvez saisir un prix de simulation en EUR.")


def real_sectors(user_id):
    """Sectors typed by the user in the real portfolio, by identifier (local data only)."""
    source = source_for(user_id) if user_id else None
    if source is None:
        return {}
    try:
        rows = parse_csv_text(source.read_text(encoding="utf-8-sig"))[0]
    except (OSError, ValueError):
        return {}
    sectors = {}
    for row in rows:
        if row["sector"] and row["identifier"] not in CASH_CURRENCIES:
            sectors.setdefault(row["identifier"].upper(), row["sector"])
    return sectors


def enrich_virtual(data, user_id=None):
    """Sector and declared dividends of simulated positions, from local data only (no network).

    A sector set on the position wins; otherwise the sector of the same identifier in the real portfolio is used."""
    account = data.get("account") or {}
    shared = real_sectors(user_id)
    for position in data.get("positions", []):
        if not position.get("isPrivate") and str(position.get("name") or "").upper() in ("", position["identifier"].upper()):
            try:
                position["name"] = resolve_asset(clean_row({"identifier": position["identifier"]}))["name"]
            except Exception:
                pass
        cached = RESOLUTION_CACHE.get((position["identifier"], "", ""))
        position["sector"] = (position.get("sector") or shared.get(position["identifier"].upper())
                              or (cached or {}).get("sector") or infer_sector(position["name"]))
        event = future_dividend(position["identifier"], position.get("quoteSymbol"), None)
        position["upcomingDividends"] = []
        if event:
            currency = event.get("currency") or position.get("quoteCurrency") or "EUR"
            if currency == "EUR":
                rate = 1.0
            elif currency == position.get("quoteCurrency") and position.get("quoteFx"):
                rate = position["quoteFx"]
            else:
                rate = account.get("usd_rate") or 1.0 if currency == "USD" else 1.0
            position["upcomingDividends"].append({"date": event["date"], "amountPerShare": event["amount"] * rate,
                                                  "source": event["source"], "sourceUrl": event.get("sourceUrl"), "estimated": False})
    # Journal: the stock name of each operation, also for positions sold since.
    names = {p["identifier"]: p.get("name") for p in data.get("positions", []) if p.get("name")}
    if user_id is not None and data.get("trades"):
        with db_connect() as db:
            for row in db.execute("SELECT identifier,name FROM real_trades WHERE user_id=? ORDER BY id", (user_id,)):
                names.setdefault(row["identifier"], row["name"])
        source = source_for(user_id)
        with CACHE_LOCK:
            cached_real = CACHE.get(str(source)) if source else None
        for asset in ((cached_real or {}).get("value") or {}).get("assets", []):
            names.setdefault(asset["id"], asset.get("name"))
        resolved = {key[0]: value.get("name") for key, value in list(RESOLUTION_CACHE.items()) if value.get("name")}
    else:
        resolved = {}
    for trade in data.get("trades", []):
        identifier = trade["identifier"]
        name = names.get(identifier) or resolved.get(identifier)
        trade["name"] = name if name and name != identifier else None
    return data


def usd_to_eur_rate():
    return paper_fx('USD')['rate']


paper_service = PaperService(db_connect, paper_quote, usd_to_eur_rate)

def trading_market(symbol, interval, updated_at):
    if interval == "1h":
        window = "5d" if updated_at and time.time()-updated_at < 4*86400 else "60d"
        return chart(symbol, window, "1h", "", extended=True)
    now = int(time.time())
    hourly_archive = interval == "1h-archive"
    start = now - 729*86400 if hourly_archive else 0
    granularity = "1h" if hourly_archive else "1d"
    url = "https://query1.finance.yahoo.com/v8/finance/chart/" + quote(symbol, safe="")
    url += f"?period1={start}&period2={now}&interval={granularity}&includePrePost={str(hourly_archive).lower()}"
    result = ((fetch_json(url).get("chart") or {}).get("result") or [None])[0]
    if not result:
        raise ValueError("Historique de cotation indisponible.")
    return result


trading_service = TradingService(
    db_connect,
    lambda text: parse_csv_text(DEFAULT_CSV.read_text(encoding="utf-8-sig") if text is None else text)[0],
    lambda identifier: resolve_asset(clean_row({"identifier": identifier})).get("symbol") or identifier,
    trading_market,
    lambda identifier, symbol: ensure_icon(identifier, symbol, ICON_DOMAINS.get(identifier, "")),
    yahoo_quotes,
)


trading_workspace = TradingWorkspace(db_connect, trading_service.instruments)
def tradingview_instruments(user_id, include_hidden=False):
    if include_hidden:
        return trading_service.instruments(user_id, include_hidden=True)
    items = trading_workspace.state(user_id)["instruments"]
    return sorted(items, key=lambda item: (item["position"] is None, item["position"] or 0, item["identifier"]))


def instrument_aliases(user_id, identifier, book_keys):
    """Every identifier of the user's operations naming the same instrument: the journal may hold the ISIN
    (US67066G1040, broker exports) and the ticker (NVDA, typed in the app) of one share."""
    marks = ",".join("?" * len(book_keys))
    with db_connect() as db:
        used = {str(r[0]).upper() for r in db.execute("SELECT identifier FROM real_trades WHERE user_id=?", (user_id,))}
        used |= {str(r[0]).upper() for r in db.execute(f"SELECT identifier FROM paper_trades WHERE user_id IN ({marks})", book_keys)}
        known = {str(r[0]).upper(): r[1] for r in db.execute(f"SELECT identifier,symbol FROM paper_quotes WHERE user_id IN ({marks})", book_keys) if r[1]}

    def symbol(item):
        if private_assets.is_private(item):
            return item
        if known.get(item):
            return known[item].upper()
        try:
            return (resolve_asset(clean_row({"identifier": item}))["symbol"] or item).upper()
        except Exception:
            return item

    candidates = sorted(used | {identifier})
    with ThreadPoolExecutor(max_workers=8) as pool:
        symbols = dict(zip(candidates, pool.map(symbol, candidates)))
    return {item for item in candidates if symbols[item] == symbols[identifier]}


def trading_transactions(user_id, raw_identifier):
    """Real and virtual trades of one instrument (every virtual portfolio), plus the average cost of open positions."""
    identifier = identifier_value(raw_identifier)
    trades, costs = [], []
    owned = paper_service.books(user_id)
    books = [book["key"] for book in owned] or [user_id]
    book_names = {book["key"]: book["name"] for book in owned}
    aliases = instrument_aliases(user_id, identifier, books)
    names = sorted(aliases)
    with db_connect() as db:
        for source, table, owners in (("real", "real_trades", [user_id]), ("virtual", "paper_trades", books)):
            for row in db.execute(f"SELECT user_id AS owner,side,shares,price,currency,original_price,fx_rate,recorded_at,group_name AS grp FROM {table} "
                                  f"WHERE user_id IN ({','.join('?' * len(owners))}) AND UPPER(identifier) IN ({','.join('?' * len(names))}) "
                                  "AND side IN ('buy','sell') ORDER BY recorded_at", (*owners, *names)):
                original = row["original_price"] if row["original_price"] is not None else row["price"]
                trades.append({"source": source, "side": row["side"], "time": row["recorded_at"] // 1000, "shares": row["shares"],
                               "price": original, "currency": row["currency"] or "EUR", "priceEur": row["price"], "group": row["grp"],
                               "portfolio": book_names.get(row["owner"]) if source == "virtual" else None})
    def average(source, positions, shares_key, price_key, currency_key):
        rows = [(p[shares_key], p[price_key], p[currency_key]) for p in positions if p.get(price_key) and p.get(shares_key, 0) > 0 and p.get(currency_key)]
        if not rows:
            return
        currency = rows[0][2]
        rows = [row for row in rows if row[2] == currency]
        shares = sum(row[0] for row in rows)
        costs.append({"source": source, "price": sum(row[0] * row[1] for row in rows) / shares, "currency": currency, "shares": shares})
    try:
        real = [asset for asset in build_portfolio(user_id, False)["assets"] if str(asset.get("id", "")).upper() in aliases and not asset.get("isCash")]
        average("real", real, "shares", "pruQuote", "pruQuoteCurrency")
    except Exception:
        pass
    try:
        virtual = [p for key in books for p in paper_service.portfolio(key, False, fetch=False)["positions"] if str(p.get("identifier", "")).upper() in aliases]
        average("virtual", virtual, "shares", "pruQuote", "pruQuoteCurrency")
    except Exception:
        pass
    return {"identifier": identifier, "transactions": trades, "pru": costs}


def forget_user_files(user_id):
    (IMPORTS / f"user_{user_id}.csv").unlink(missing_ok=True)
    with CACHE_LOCK:
        for key in [key for key in CACHE if str(key).endswith(f"user_{user_id}.csv")]:
            CACHE.pop(key, None)


account_service = AccountService(db_connect, password_digest, forget_user_files)
view_state = ViewStateService(db_connect)
news_service = NewsService(db_connect, tradingview_instruments)


def paper_fx(currency):
    if currency not in ('EUR', 'USD'):
        raise ValueError('Choisissez EUR ou USD.')
    if currency == 'EUR':
        return {'currency':'EUR','rate':1.0}
    try:
        meta = chart('USDEUR=X', '5d', '1d', '').get('meta') or {}
        rate = positive_number(meta.get('regularMarketPrice'), 'Taux USD vers EUR', 1e6)
        return {'currency':'USD','rate':rate,'quotedAt':meta.get('regularMarketTime')}
    except Exception:
        raise ValueError('Taux de change indisponible. Saisissez le nombre d’euros pour 1 USD pour votre simulation.')


def prepare_paper_import(text):
    rows, errors = parse_csv_text(text)
    for index, row in enumerate(rows, 2):
        try:
            shares = float(row['shares'].replace(',', '.'))
            pru = parse_money(row['pru'])[0]
            if not math.isfinite(shares) or not 0 <= shares <= 1e9 or not math.isfinite(pru) or not 0 <= pru <= 1e9:
                raise ValueError('quantité ou PRU invalide')
            if len(row['group']) > 200:
                raise ValueError('nom d’enveloppe trop long')
            if row['identifier'] not in CASH_CURRENCIES:
                identifier_value(row['identifier'])
            if row['current_price']:
                value = parse_money(row['current_price'])[0]
                if not math.isfinite(value) or value < 0:
                    raise ValueError('prix actuel invalide')
        except (ValueError, OverflowError) as error:
            errors.append(f'ligne {index}: {error}')
    if errors:
        return [], 0, errors
    with ThreadPoolExecutor(max_workers=min(10, max(1,len(rows)))) as pool:
        items = list(pool.map(fetch_asset_market, [(row,index) for index,row in enumerate(rows)]))
    currencies = ['USD']
    for item in items:
        currencies.extend([(item['market'] or {}).get('meta',{}).get('currency') or item['fallbackCurrency'],parse_money(item['row']['pru'])[1]])
    rates = fx_rates(currencies)
    positions, cash = {}, 0
    for item in items:
        asset = finish_asset(item,rates)
        if asset['isCash']:
            cash += asset['value'] or 0
            continue
        if not asset['shares']:
            continue
        price = asset['priceEur'] if asset['priceEur'] is not None else asset['pruEur']
        if not all(math.isfinite(v) and 0 <= v <= 1e12 for v in (price,asset['cost'],asset['shares']*price)):
            return [],0,['Valeur ou coût de position invalide.']
        key = (asset['group'],asset['id'].upper())
        if key not in positions:
            positions[key] = {'identifier':key[1],'group':key[0],'name':asset['name'],'shares':0,'cost':0,
                              'price':price,'quoted_at':int(time.time()*1000) if item['market'] else 0,
                              'sector':item['row']['sector']}
        positions[key]['shares'] += asset['shares']
        positions[key]['cost'] += asset['cost']
        if positions[key]['shares'] > 1e9:
            return [],0,['Quantité totale trop élevée pour une position.']
    if cash+sum(p['cost'] for p in positions.values()) > 1e12:
        return [],0,['Capital total trop élevé.']
    return list(positions.values()),cash,[]


def suggestions(user_id):
    """Envelopes and sectors already typed by the user (real CSV, real operations, every virtual portfolio)."""
    groups, sectors = set(), set()
    source = source_for(user_id)
    if source is not None:
        try:
            for row in parse_csv_text(source.read_text(encoding="utf-8-sig"))[0]:
                if row["identifier"] in CASH_CURRENCIES:
                    continue
                groups.add(row["group"]); sectors.add(row["sector"])
        except (OSError, ValueError):
            pass
    keys = [book["key"] for book in paper_service.books(user_id)]
    with db_connect() as db:
        groups.update(r[0] for r in db.execute("SELECT DISTINCT group_name FROM real_trades WHERE user_id=?", (user_id,)))
        for key in keys:
            groups.update(r[0] for r in db.execute("SELECT DISTINCT group_name FROM paper_positions WHERE user_id=? UNION SELECT DISTINCT group_name FROM paper_trades WHERE user_id=?", (key, key)))
            sectors.update(r[0] for r in db.execute("SELECT DISTINCT sector FROM paper_positions WHERE user_id=?", (key,)))
    def clean(values):
        # One entry per name whatever its case, keeping the capitalised spelling ("Datacenter" over "datacenter").
        unique = {}
        for value in values:
            value = value.strip() if isinstance(value, str) else ""
            if value and value != "Liquidités" and (value.casefold() not in unique or unique[value.casefold()] > value):
                unique[value.casefold()] = value
        return sorted(unique.values(), key=str.casefold)
    return {"groups": clean(groups), "sectors": clean(sectors)}


def private_overview(user_id):
    """The user's private ISINs with where they are held (real lines, virtual lines)."""
    held_real = defaultdict(int)
    source = source_for(user_id)
    if source is not None:
        try:
            for row in parse_csv_text(source.read_text(encoding="utf-8-sig"))[0]:
                if private_assets.is_private(row["identifier"]) and float(row["shares"].replace(",", ".") or 0) > 0:
                    held_real[row["identifier"]] += 1
        except (OSError, ValueError):
            pass
    held_virtual = defaultdict(int)
    with db_connect() as db:
        assets = private_assets.all_for(db, user_id)
        for key in [r[0] for r in db.execute("SELECT key FROM paper_books WHERE user_id=?", (user_id,))]:
            for identifier, count in db.execute("SELECT identifier,COUNT(*) FROM paper_positions WHERE user_id=? AND shares>0 GROUP BY identifier", (key,)):
                if private_assets.is_private(identifier):
                    held_virtual[identifier] += count
    return {"assets": sorted(({"identifier": identifier, "name": asset["name"], "price": asset["price"], "updatedAt": asset["updated_at"],
                               "realLines": held_real[identifier], "virtualLines": held_virtual[identifier]}
                              for identifier, asset in assets.items()), key=lambda item: item["name"].casefold())}


def change_private_price(user_id, data):
    identifier = str(data.get("identifier") or "")
    price = positive_number(data.get("price"), "Prix", 1e9)
    with db_connect() as db:
        db.execute("BEGIN IMMEDIATE")
        private_assets.set_price(db, user_id, identifier, price)
    # Revalue everything that holds it now, so the history records the new price at once.
    forget_portfolio_cache(user_id)
    try:
        build_portfolio(user_id, True)
    except Exception:
        pass
    for book in paper_service.books(user_id):
        paper_service.portfolio(book["key"], False, fetch=False)
    return private_overview(user_id)


def delete_private(user_id, data):
    identifier = str(data.get("identifier") or "")
    item = next((a for a in private_overview(user_id)["assets"] if a["identifier"] == identifier), None)
    if item is None:
        raise ValueError("ISIN privé introuvable.")
    if item["realLines"] or item["virtualLines"]:
        raise ValueError("Cet ISIN privé est encore détenu : vendez la position d’abord.")
    with db_connect() as db:
        private_assets.delete(db, user_id, identifier)
    return private_overview(user_id)


def comparison(user_id, requested, force=False):
    """Real portfolio against one or several virtual books; the first book by default."""
    books = paper_service.books(user_id)
    keys = []
    for value in str(requested or "").split(","):
        if value.strip():
            try:
                key = paper_service.resolve(user_id, value.strip())
            except ValueError:  # forgotten selection of a deleted portfolio
                continue
            if key not in keys:
                keys.append(key)
    if not keys and books:
        keys = [books[0]["key"]]
    if len(keys) > 8:
        raise ValueError("Comparez au plus 8 portefeuilles virtuels.")
    real = real_view(user_id, force)  # with its deposits: the comparison corrects for them
    names = {book["key"]: book["name"] for book in books}
    virtuals = [{**virtual_portfolio(key, force), "key": key, "name": names.get(key, "Virtuel")} for key in keys]
    lines = {"real": real["series"], **{f"v{v['key']}": v["series"] for v in virtuals if v.get("account")}}
    series = compare_many(lines, common=False) if len(lines) > 1 else []
    return {"real": real, "virtuals": virtuals, "portfolios": books, "selected": keys, "series": series}


def import_backup(user_id, data):
    if data.get("confirmed") is not True:
        raise ValueError("Veuillez confirmer l’import de la sauvegarde.")
    with portfolio_lock(user_id), closing(db_connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        account_service.verify(db, user_id, data.get("password"))
        result = backup.import_profile(db, user_id, data.get("backup"), account_service._erase)
    forget_user_files(user_id)
    return result


# The site's icon lives in data/; these are the addresses browsers and iOS ask for.
SITE_ICONS = {"/logo.svg": "logo.svg", "/apple-touch-icon.png": "apple-touch-icon.png",
              "/apple-touch-icon-precomposed.png": "apple-touch-icon.png", "/icon-512.png": "icon-512.png",
              "/favicon.ico": "favicon.png"}


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".webmanifest": "application/manifest+json"}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC), **kwargs)

    def end_headers(self):
        # Pages must be revalidated after a deploy: they name the scripts (versioned) they load.
        path = urlparse(self.path).path
        if self.command in ("GET", "HEAD") and (path.endswith(".html") or path == "/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def translate_path(self, path):
        clean = urlparse(path).path
        if clean in SITE_ICONS:
            return str(DATA / SITE_ICONS[clean])
        if clean.startswith("/icons/") and "/" not in clean[7:] and ".." not in clean:
            saved = icons_dir() / clean[7:]
            if saved.is_file():
                return str(saved)
        return super().translate_path(path)

    def log_message(self, fmt, *args):
        print(f"[{datetime.now(timezone.utc).isoformat(timespec='seconds')}] {fmt % args}")

    def send_json(self, status, body, cookie=None):
        data = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def body(self, limit=None):
        length = int(self.headers.get("Content-Length", "0"))
        if length > (limit or MAX_UPLOAD):
            raise ValueError(f"fichier trop volumineux (maximum {(limit or MAX_UPLOAD) // 1_000_000} Mo)")
        return self.rfile.read(length)

    def json_body(self, limit=None):
        return json.loads(self.body(limit).decode("utf-8"))

    def session_token(self):
        cookie = SimpleCookie(self.headers.get("Cookie", ""))
        return cookie.get(SESSION_COOKIE).value if cookie.get(SESSION_COOKIE) else None

    def current_user(self):
        token = self.session_token()
        if not token:
            return None
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        with db_connect() as db:
            row = db.execute("SELECT users.id,users.name,users.email FROM sessions JOIN users ON users.id=sessions.user_id WHERE token_hash=? AND expires_at>?",
                             (token_hash, int(time.time()))).fetchone()
        return dict(row) if row else None

    def create_session(self, user_id):
        token = secrets.token_urlsafe(32)
        with db_connect() as db:
            db.execute("DELETE FROM sessions WHERE expires_at<=?", (int(time.time()),))
            db.execute("INSERT INTO sessions VALUES (?,?,?)", (hashlib.sha256(token.encode()).hexdigest(), user_id, int(time.time()) + SESSION_SECONDS))
        return f"{SESSION_COOKIE}={token}; Path=/; Max-Age={SESSION_SECONDS}; HttpOnly; SameSite=Strict"

    def require_user(self):
        user = self.current_user()
        if not user:
            self.send_json(401, {"error": "authentication_required"})
        return user

    def base_url(self):
        host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "localhost"
        proto = self.headers.get("X-Forwarded-Proto") or "http"
        return f"{'https' if proto == 'https' else 'http'}://{host.split(',')[0].strip()}"

    def account_post(self, parsed):
        user = self.require_user()
        if not user:
            return
        data = self.json_body(BACKUP_UPLOAD if parsed.path == "/api/account/import" else None)
        if not isinstance(data, dict):
            raise ValueError("Données invalides.")
        uid, action = user["id"], parsed.path.rsplit("/", 1)[-1]
        if action == "import":
            return self.send_json(200, import_backup(uid, data))
        if action == "profile":
            return self.send_json(200, {"user": account_service.update_profile(uid, data)})
        if action == "settings":
            return self.send_json(200, {"settings": account_service.set_settings(uid, data)})
        if action == "password":
            token = self.session_token()
            account_service.change_password(uid, data.get("current"), data.get("password"),
                                            hashlib.sha256(token.encode()).hexdigest() if token else None)
            return self.send_json(200, {"ok": True})
        if action == "reset":
            account_service.reset(uid, data.get("password"))
            return self.send_json(200, {"ok": True})
        if action == "delete":
            account_service.delete(uid, data.get("password"))
            return self.send_json(200, {"ok": True}, f"{SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict")
        return self.send_json(404, {"error": "not_found"})

    def news_get(self, parsed):
        user = self.require_user()
        if not user:
            return
        query = parse_qs(parsed.query)
        if parsed.path == "/api/news/config":
            return self.send_json(200, news_service.config(user["id"]))
        return self.send_json(200, news_service.articles(user["id"], query.get("page", ["1"])[0], query.get("identifier", [""])[0] or None))

    def news_post(self, parsed):
        if parsed.path == "/api/news/articles":
            header = self.headers.get("Authorization", "")
            auth = news_service.authenticate(header[7:].strip() if header[:7].lower() == "bearer " else "")
            if not auth:
                return self.send_json(401, {"error": "invalid_token"})
            data = self.json_body()
            if not isinstance(data, dict):
                raise ValueError("Données invalides.")
            return self.send_json(200, news_service.publish(auth, data))
        user = self.require_user()
        if not user:
            return
        data = self.json_body()
        if not isinstance(data, dict):
            raise ValueError("Données invalides.")
        uid, action = user["id"], parsed.path.rsplit("/", 1)[-1]
        if action == "tracked":
            return self.send_json(200, {"tracked": news_service.set_tracked(uid, data.get("identifiers"))})
        if action == "tokens":
            return self.send_json(200, news_service.create_token(uid, data.get("name")))
        if action == "prompt":
            return self.send_json(200, {"prompt": news_service.prompt(uid, data.get("tokenId"), data.get("identifiers"),
                                                                      data.get("time"), self.base_url(), data.get("lang") if isinstance(data.get("lang"), str) else "fr")})
        if action in {"delete-token", "delete-article"}:
            target = data.get("id")
            if not isinstance(target, int) or isinstance(target, bool):
                raise ValueError("Identifiant invalide.")
            (news_service.delete_token if action == "delete-token" else news_service.delete_article)(uid, target)
            return self.send_json(200, {"ok": True})
        return self.send_json(404, {"error": "not_found"})

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path in {"/api/news", "/api/news/config"}:
            try:
                return self.news_get(parsed)
            except ValueError as error:
                return self.send_json(400, {"error": str(error)})
        if parsed.path in {"/api/trading", "/api/trading/history", "/api/trading/drawings", "/api/trading/measure", "/api/trading/transactions"}:
            user = self.require_user()
            if not user:
                return
            try:
                if parsed.path == "/api/trading":
                    return self.send_json(200, trading_workspace.state(user["id"]))
                query = parse_qs(parsed.query)
                if parsed.path == "/api/trading/transactions":
                    return self.send_json(200, trading_transactions(user["id"], query.get("identifier", [""])[0]))
                if parsed.path == "/api/trading/measure":
                    return self.send_json(200, {"measure": trading_workspace.measure(user["id"], query.get("identifier", [""])[0])})
                if parsed.path == "/api/trading/drawings":
                    return self.send_json(200, {"zones": trading_workspace.drawings(user["id"], query.get("identifier", [""])[0])})
                return self.send_json(200, trading_service.history(user["id"],
                                     query.get("identifier", [""])[0], query.get("period", ["1h"])[0],
                                     query.get("extended", ["1"])[0] != "0",
                                     query.get("archive", ["0"])[0] == "1",
                                     query.get("trend", ["0"])[0] == "1"))
            except ValueError as error:
                return self.send_json(400, {"error": str(error)})
            except Exception:
                return self.send_json(500, {"error": "Historique momentanément indisponible."})
        if parsed.path in {"/api/virtual", "/api/virtual/quote", "/api/virtual/fx", "/api/comparison", "/api/virtual/portfolios"}:
            user = self.require_user()
            if not user:
                return
            try:
                query = parse_qs(parsed.query)
                force = query.get("refresh", ["0"])[0] == "1"
                if parsed.path == "/api/virtual/fx":
                    return self.send_json(200, paper_fx(query.get('currency',['USD'])[0]))
                if parsed.path == "/api/virtual/quote":
                    quote_data=paper_quote(query.get("identifier", [""])[0])
                    return self.send_json(200, {key:value for key,value in quote_data.items() if key!='marketHistory'})
                if parsed.path == "/api/virtual/portfolios":
                    return self.send_json(200, {"portfolios": paper_service.books(user["id"])})
                if parsed.path == "/api/virtual":
                    books = paper_service.books(user["id"])
                    try:
                        key = paper_service.resolve(user["id"], query.get("portfolio", [""])[0])
                    except ValueError:  # a deleted or foreign portfolio: show the default one
                        key = paper_service.resolve(user["id"])
                    virtual = enrich_virtual(virtual_portfolio(key, force), user["id"])
                    return self.send_json(200, {**virtual, "portfolio": key, "portfolios": books})
                return self.send_json(200, comparison(user["id"], query.get("portfolios", [""])[0], force))
            except ValueError as error:
                return self.send_json(400, {"error": str(error)})
            except Exception as error:
                return self.send_json(500, {"error": str(error)})
        if parsed.path == "/api/view-state":
            user = self.require_user()
            if not user:
                return
            return self.send_json(200, {"state": view_state.state(user["id"])})
        if parsed.path == "/api/private":
            user = self.require_user()
            if not user:
                return
            return self.send_json(200, private_overview(user["id"]))
        if parsed.path == "/api/suggestions":
            user = self.require_user()
            if not user:
                return
            return self.send_json(200, suggestions(user["id"]))
        if parsed.path == "/api/auth/me":
            user = self.current_user()
            return self.send_json(200 if user else 401, {"user": account_service.profile(user["id"])} if user else {"error": "authentication_required"})
        if parsed.path == "/api/account/export":
            user = self.require_user()
            if not user:
                return
            with db_connect() as db:
                content = json.dumps(backup.export_profile(db, user["id"], APP_VERSION), ensure_ascii=False, separators=(",", ":")).encode()
            stamp = datetime.now().strftime("%Y%m%d-%H%M")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Disposition", f'attachment; filename="freenary-{stamp}.json"')
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)
            return
        if parsed.path == "/api/portfolio/export":
            user = self.require_user()
            if not user:
                return
            try:
                content = portfolio_csv_export(user["id"]).encode("utf-8-sig")
            except (OSError, ValueError):
                return self.send_json(500, {"error": "Export du portefeuille impossible."})
            self.send_response(200)
            self.send_header("Content-Type", "text/csv; charset=utf-8")
            self.send_header("Content-Disposition", 'attachment; filename="assets.csv"')
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)
            return
        if parsed.path == "/api/portfolio":
            user = self.require_user()
            if not user:
                return
            try:
                force = parse_qs(parsed.query).get("refresh", ["0"])[0] == "1"
                return self.send_json(200, real_view(user["id"], force))
            except Exception as error:
                return self.send_json(500, {"error": str(error)})
        if parsed.path in {"/", "/index.html", "/trading.html", "/virtuel.html", "/comparaison.html"} and not self.current_user():
            self.send_response(302)
            self.send_header("Location", "/auth.html")
            self.end_headers()
            return
        if parsed.path == "/":
            self.path = "/trading.html"
        super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        try:
            if parsed.path.startswith("/api/news/"):
                return self.news_post(parsed)
            if parsed.path.startswith("/api/account/"):
                return self.account_post(parsed)
            if parsed.path in {"/api/trading/preferences", "/api/trading/organization", "/api/trading/drawings", "/api/trading/measure"}:
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict):
                    raise ValueError("Données invalides.")
                uid = user["id"]
                if parsed.path.endswith("/preferences"):
                    return self.send_json(200, trading_workspace.preference(uid, data.get("trend")))
                if parsed.path.endswith("/organization"):
                    return self.send_json(200, trading_workspace.organize(uid, data))
                if parsed.path.endswith("/measure"):
                    return self.send_json(200, {"measure": trading_workspace.change_measure(uid, data)})
                return self.send_json(200, {"zones": trading_workspace.change_drawing(uid, data)})
            if parsed.path == "/api/trading/watchlist":
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict):
                    raise ValueError("Données invalides.")
                identifier = trading_service.watch(user["id"], data.get("identifier"), data.get("remove") is True)
                return self.send_json(200, {"identifier": identifier})
            if parsed.path == "/api/portfolio/position/delete":
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict):
                    raise ValueError("Données invalides.")
                delete_real_line(user["id"], data)
                return self.send_json(200, real_view(user["id"], True))
            if parsed.path in {"/api/portfolio/deposit", "/api/portfolio/envelope"}:
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict):
                    raise ValueError("Données invalides.")
                if parsed.path.endswith("/deposit"):
                    real_deposit(user["id"], data)
                else:
                    real_envelope(user["id"], data)
                return self.send_json(200, real_view(user["id"], True))
            if parsed.path in {"/api/private/price", "/api/private/delete"}:
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict):
                    raise ValueError("Données invalides.")
                action = change_private_price if parsed.path.endswith("/price") else delete_private
                return self.send_json(200, action(user["id"], data))
            if parsed.path == "/api/virtual/position/delete":
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict) or data.get("confirmed") is not True:
                    raise ValueError("Veuillez confirmer la suppression.")
                paper_service.delete_position(paper_service.resolve(user["id"], data.get("portfolio")), data)
                return self.send_json(200, {"ok": True})
            if parsed.path in {"/api/virtual/deposit", "/api/virtual/envelope"}:
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict):
                    raise ValueError("Données invalides.")
                key = paper_service.resolve(user["id"], data.get("portfolio"))
                if parsed.path.endswith("/deposit"):
                    paper_service.deposit(key, data)
                else:
                    paper_service.envelope(key, data)
                return self.send_json(200, {"ok": True})
            if parsed.path == "/api/portfolio/cash/remove":
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict):
                    raise ValueError("Données invalides.")
                remove_real_cash(user["id"], data)
                return self.send_json(200, real_view(user["id"], True))
            if parsed.path == "/api/portfolio/cash/set":
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict):
                    raise ValueError("Données invalides.")
                set_real_cash(user["id"], data)
                return self.send_json(200, real_view(user["id"], True))
            if parsed.path in {"/api/portfolio/trade", "/api/portfolio/position/edit"}:
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict):
                    raise ValueError("Données invalides.")
                if parsed.path.endswith("/edit"):
                    data = {**data, "side": "edit", "price": data.get("pru")}
                elif data.get("side") not in {"buy", "sell"}:
                    raise ValueError("Indiquez un achat ou une vente.")
                real_trade(user["id"], data)
                return self.send_json(200, real_view(user["id"], True))
            if parsed.path in {"/api/virtual/reset-graph", "/api/virtual/reset-simulation", "/api/virtual/position/edit", "/api/virtual/position/sell", "/api/virtual/cash"}:
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data,dict):
                    raise ValueError('Données invalides.')
                if parsed.path in {"/api/virtual/reset-graph", "/api/virtual/reset-simulation", "/api/virtual/position/sell"} and data.get('confirmed') is not True:
                    raise ValueError('Veuillez confirmer cette opération.')
                key = paper_service.resolve(user['id'], data.get('portfolio'))
                if parsed.path == "/api/virtual/reset-simulation":
                    paper_service.reset_simulation(key,data.get('initialCash'))
                elif parsed.path == "/api/virtual/reset-graph":
                    paper_service.reset_graph(key)
                elif parsed.path == "/api/virtual/position/edit":
                    paper_service.edit_position(key,data)
                elif parsed.path == "/api/virtual/cash":
                    paper_service.set_cash(key,data)
                else:
                    sell_all=data.get('sellAll',True)
                    if not isinstance(sell_all,bool) or (not sell_all and 'shares' not in data):
                        raise ValueError('Indiquez une quantité à vendre ou choisissez Tout vendre.')
                    paper_service.trade(key,{**data,'side':'sell','shares':data.get('shares',1),'sellAll':sell_all})
                return self.send_json(200, {'ok':True})
            if parsed.path in {"/api/virtual/create", "/api/virtual/trade"}:
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict):
                    raise ValueError("Données invalides.")
                if parsed.path == "/api/virtual/create":
                    paper_service.create(paper_service.resolve(user["id"]), data.get("initialCash"))
                else:
                    if data.get("private"):
                        data = private_trade_data(user["id"], data)
                    paper_service.trade(paper_service.resolve(user["id"], data.get("portfolio")), data)
                return self.send_json(200, {"ok": True})
            if parsed.path == "/api/view-state":
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict):
                    raise ValueError("Données invalides.")
                return self.send_json(200, {"state": view_state.update(user["id"], data.get("state"))})
            if parsed.path in {"/api/virtual/portfolios/create", "/api/virtual/portfolios/rename", "/api/virtual/portfolios/delete"}:
                user = self.require_user()
                if not user:
                    return
                data = self.json_body()
                if not isinstance(data, dict):
                    raise ValueError("Données invalides.")
                action = parsed.path.rsplit("/", 1)[-1]
                key = data.get("portfolio")
                if action == "create":
                    key = paper_service.create_book(user["id"], data.get("name"), data.get("initialCash"))
                elif action == "rename":
                    paper_service.rename_book(user["id"], key, data.get("name"))
                else:
                    if data.get("confirmed") is not True:
                        raise ValueError("Veuillez confirmer la suppression.")
                    paper_service.delete_book(user["id"], key)
                    key = None
                return self.send_json(200, {"portfolio": key, "portfolios": paper_service.books(user["id"])})
            if parsed.path == "/api/auth/register":
                data = self.json_body()
                email, password = str(data.get("email", "")).strip().lower(), str(data.get("password", ""))
                if "@" not in email or not password:
                    return self.send_json(400, {"error": "E-mail valide et mot de passe requis."})
                name = email.split("@", 1)[0].replace(".", " ").replace("_", " ").split()[0].capitalize()
                salt = secrets.token_bytes(16)
                try:
                    with db_connect() as db:
                        cursor = db.execute("INSERT INTO users(name,email,salt,password_hash,created_at) VALUES(?,?,?,?,?)",
                                            (name, email, salt, password_digest(password, salt), int(time.time())))
                        user_id = cursor.lastrowid
                except sqlite3.IntegrityError:
                    return self.send_json(409, {"error": "Un compte existe déjà avec cet e-mail."})
                return self.send_json(201, {"user": {"id": user_id, "name": name, "email": email}}, self.create_session(user_id))
            if parsed.path == "/api/auth/login":
                data = self.json_body()
                email, password = str(data.get("email", "")).strip().lower(), str(data.get("password", ""))
                with db_connect() as db:
                    row = db.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
                valid = row and hmac.compare_digest(row["password_hash"], password_digest(password, row["salt"]))
                if not valid:
                    return self.send_json(401, {"error": "E-mail ou mot de passe incorrect."})
                user = {"id": row["id"], "name": row["name"], "email": row["email"]}
                return self.send_json(200, {"user": user}, self.create_session(row["id"]))
            if parsed.path == "/api/auth/logout":
                token = self.session_token()
                if token:
                    with db_connect() as db:
                        db.execute("DELETE FROM sessions WHERE token_hash=?", (hashlib.sha256(token.encode()).hexdigest(),))
                return self.send_json(200, {"ok": True}, f"{SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict")
            if parsed.path == "/api/portfolio/reset-graph":
                user = self.require_user()
                if not user:
                    return
                if self.json_body().get("confirmed") is not True:
                    return self.send_json(400, {"error": "Veuillez confirmer la remise à zéro du graphique."})
                reset_graph(user["id"])
                return self.send_json(200, {"ok": True})
            if parsed.path == "/api/import":
                user = self.require_user()
                if not user:
                    return
                raw = self.body()
                try:
                    text = raw.decode("utf-8-sig")
                except UnicodeDecodeError:
                    return self.send_json(400, {"error": "Le CSV doit être encodé en UTF-8."})
                rows, errors = parse_csv_text(text)
                if errors:
                    return self.send_json(400, {"error": "CSV invalide", "details": errors})
                with portfolio_lock(user["id"]):
                    target = save_import(user["id"], text, self.headers.get("X-Filename", "portfolio.csv"))
                    portfolio = real_view(user["id"], True)
                return self.send_json(200, {"imported": len(rows), "portfolio": portfolio, "issues": portfolio["issues"], "sourceName": target.name})
            return self.send_json(404, {"error": "Not found"})
        except (ValueError, json.JSONDecodeError) as error:
            return self.send_json(400, {"error": str(error)})
        except Exception as error:
            return self.send_json(500, {"error": str(error)})


if __name__ == "__main__":
    init_state()
    threading.Thread(target=trading_service.run, name="trading-refresh", daemon=True).start()
    threading.Thread(target=backfill_icons, name="icon-backfill", daemon=True).start()
    server = ThreadingHTTPServer(("", PORT), Handler)
    print(f"Freenary is running at http://localhost:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()
