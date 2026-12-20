"""(Re)create the demo account user / user with a believable year of history.

Real portfolio with three envelopes, two virtual portfolios with their own envelopes, monthly deposits, purchases
spread over the year, daily snapshots valued with the real Yahoo closes (so the history joins today's live quotes).
Everything the account held before is erased. Run on the server:

    docker exec -w /app/src freenary python3 scripts/seed_demo.py
"""
import bisect
import secrets
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server  # noqa: E402
import envelopes  # noqa: E402

DAYS = 400  # a bit more than a year of history
# envelope -> [(symbol, name, sector, [(days ago, shares bought)])]
REAL = {
    "PEA Boursorama": [("MC.PA", "LVMH", "Luxe", [(390, 4), (210, 2)]),
                       ("AI.PA", "Air Liquide", "Industrie", [(360, 12)]),
                       ("TTE.PA", "TotalEnergies", "Énergie", [(330, 30), (95, 20)])],
    "CTO Trade Republic": [("AAPL", "Apple", "Technologie", [(380, 12)]),
                           ("NVDA", "NVIDIA", "Semi-conducteurs", [(300, 35), (130, 15)]),
                           ("MSFT", "Microsoft", "Technologie", [(250, 6)])],
    "PER Linxea": [("IWDA.AS", "iShares Core MSCI World", "ETF Monde", [(395, 60), (200, 40), (70, 25)])],
}
VIRTUAL = {
    "Tech US 50k": {"CTO Tech": [("NVDA", "NVIDIA", "Semi-conducteurs", [(340, 60)]),
                                 ("AMD", "AMD", "Semi-conducteurs", [(300, 40)]),
                                 ("GOOGL", "Alphabet", "Technologie", [(260, 30), (120, 20)])],
                    "PEA Europe": [("ASML.AS", "ASML", "Semi-conducteurs", [(320, 8)]),
                                   ("SAP.DE", "SAP", "Logiciels", [(220, 15)])]},
    "Dividendes 30k": {"Rendement": [("TTE.PA", "TotalEnergies", "Énergie", [(380, 120)]),
                                     ("KO", "Coca-Cola", "Consommation", [(350, 90)]),
                                     ("O", "Realty Income", "Immobilier", [(280, 70)]),
                                     ("SAN.PA", "Sanofi", "Santé", [(150, 40)])]},
}
USD = {"AAPL", "NVDA", "MSFT", "AMD", "GOOGL", "KO", "O"}


def closes(symbol):
    """[(timestamp ms, close)] of the last two years, in the quote currency."""
    data = server.chart(symbol, "2y", "1d", "")
    times = data.get("timestamp") or []
    values = ((data.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    return [(t * 1000, v) for t, v in zip(times, values) if v]


class Prices:
    def __init__(self, symbols):
        self.series = {symbol: closes(symbol) for symbol in symbols | {"USDEUR=X"}}
        self.times = {symbol: [t for t, _ in series] for symbol, series in self.series.items()}

    def at(self, symbol, when):
        """Last close at or before when (the first one when earlier)."""
        index = bisect.bisect_right(self.times[symbol], when) - 1
        return self.series[symbol][max(0, index)][1]

    def eur(self, symbol, when):
        price = self.at(symbol, when)
        rate = self.at("USDEUR=X", when) if symbol in USD else 1.0
        return price * rate, price, rate


def daily_times(prices, start):
    """One observation per weekday at 17:35, from start to yesterday."""
    day = datetime.fromtimestamp(start / 1000).replace(hour=17, minute=35, second=0, microsecond=0)
    end = datetime.now() - timedelta(days=1)
    result = []
    while day <= end:
        if day.weekday() < 5:
            result.append(int(day.timestamp() * 1000))
        day += timedelta(days=1)
    return result


def plan(holdings, now):
    """Purchases sorted by date: (time, envelope, symbol, name, sector, shares)."""
    buys = []
    for envelope, lines in holdings.items():
        for symbol, name, sector, steps in lines:
            for days_ago, shares in steps:
                buys.append((now - days_ago * 86_400_000, envelope, symbol, name, sector, shares))
    return sorted(buys)


def history(prices, holdings, buys, times):
    """Daily total and per-asset values, plus the cash of each envelope (deposits − purchases)."""
    cash_events = {}
    for when, envelope, symbol, _, _, shares in buys:
        cost = prices.eur(symbol, when)[0] * shares
        deposit = (int(cost / 500) + 1) * 500  # a round deposit just before each purchase
        cash_events.setdefault(envelope, []).append((when - 3_600_000, deposit, cost))
    rows, totals = [], []
    for t in times:
        total = 0.0
        for envelope, lines in holdings.items():
            for symbol, *_ in lines:
                shares = sum(b[5] for b in buys if b[1] == envelope and b[2] == symbol and b[0] <= t)
                if shares:
                    value = shares * prices.eur(symbol, t)[0]
                    rows.append((envelope, symbol, t, value)); total += value
            cash = sum(d - c for when, d, c in cash_events.get(envelope, []) if when <= t)
            if any(when <= t for when, _, _ in cash_events.get(envelope, [])):
                rows.append((envelope, "LIQUIDITY_EURO", t, cash)); total += cash
        totals.append((t, total))
    return rows, totals, cash_events


def seed():
    now = int(time.time() * 1000)
    symbols = {line[0] for h in [REAL, *VIRTUAL.values()] for lines in h.values() for line in lines}
    prices = Prices(symbols)
    with server.db_connect() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT id FROM users WHERE email='user'").fetchone()
        if row:
            uid = row[0]
        else:
            salt = secrets.token_bytes(16)
            uid = db.execute("INSERT INTO users(name,email,salt,password_hash,created_at) VALUES(?,?,?,?,?)",
                             ("Démo", "user", salt, server.password_digest("user", salt), int(time.time()))).lastrowid
        db.execute("UPDATE users SET name='Démo' WHERE id=?", (uid,))
        server.account_service._erase(db, uid)
        db.execute("INSERT OR IGNORE INTO user_settings(user_id) VALUES(?)", (uid,))
        db.execute("UPDATE user_settings SET first_name='Démo',last_name='' WHERE user_id=?", (uid,))

        # ---------- real portfolio ----------
        buys = plan(REAL, now)
        times = daily_times(prices, min(b[0] for b in buys))
        rows, totals, cash_events = history(prices, REAL, buys, times)
        lines = ["ISIN;groups_name;total_share;PRU;name;Sector"]
        for envelope, holdings in REAL.items():
            envelopes.ensure(db, "real", uid, envelope)
            for symbol, name, sector, _ in holdings:
                mine = [b for b in buys if b[1] == envelope and b[2] == symbol]
                shares = sum(b[5] for b in mine)
                native = sum(prices.eur(symbol, b[0])[1] * b[5] for b in mine) / shares
                lines.append(f"{symbol};{envelope};{shares};{native:.4f}{'$' if symbol in USD else '€'};{name};{sector}")
                for when, _, _, _, _, count in mine:
                    eur, original, rate = prices.eur(symbol, when)
                    db.execute("INSERT INTO real_trades(user_id,identifier,name,group_name,side,shares,price,currency,original_price,fx_rate,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                               (uid, symbol, name, envelope, "buy", count, eur, "USD" if symbol in USD else "EUR", original, rate, when))
            cash = 0.0
            for when, deposit, cost in cash_events.get(envelope, []):
                envelopes.record_deposit(db, "real", uid, envelope, deposit, when)
                cash += deposit - cost
            lines.append(f"LIQUIDITY_EURO;{envelope};{cash:.2f};NONE;Liquidités;")
        csv_text = "\n".join(lines) + "\n"
        db.execute("INSERT INTO portfolios(user_id,csv_text,filename,updated_at) VALUES(?,?,?,?)", (uid, csv_text, "demo.csv", int(time.time())))
        db.executemany("INSERT OR REPLACE INTO portfolio_snapshots VALUES(?,?,?)", [(uid, t, v) for t, v in totals])
        db.executemany("INSERT OR REPLACE INTO asset_snapshots VALUES(?,?,?,?)", [(uid, f"{e}|{s}", t, v) for e, s, t, v in rows])

        # ---------- virtual portfolios ----------
        for index, (book, holdings) in enumerate(VIRTUAL.items()):
            key = uid if index == 0 else min(db.execute("SELECT MIN(key) FROM paper_books").fetchone()[0] or 0, 0) - 1
            buys = plan(holdings, now)
            start = min(b[0] for b in buys) - 86_400_000
            times = daily_times(prices, start)
            rows, totals, cash_events = history(prices, holdings, buys, times)
            deposits = sum(d for events in cash_events.values() for _, d, _ in events)
            db.execute("INSERT INTO paper_books(key,user_id,name,created_at) VALUES(?,?,?,?)", (key, uid, book, start))
            db.execute("INSERT INTO paper_accounts(user_id,initial_cash,cash,created_at) VALUES(?,?,0,?)", (key, deposits, start))
            for envelope, lines_ in holdings.items():
                envelopes.ensure(db, "virtual", key, envelope)
                cash = 0.0
                for when, deposit, cost in cash_events.get(envelope, []):
                    envelopes.record_deposit(db, "virtual", key, envelope, deposit, when)
                    cash += deposit - cost
                envelopes.set_virtual_cash(db, key, envelope, "EUR", cash)
                for symbol, name, sector, _ in lines_:
                    mine = [b for b in buys if b[1] == envelope and b[2] == symbol]
                    shares = sum(b[5] for b in mine)
                    cost = 0.0
                    for when, _, _, _, _, count in mine:
                        eur, original, rate = prices.eur(symbol, when)
                        cost += eur * count
                        db.execute("INSERT INTO paper_trades(user_id,identifier,side,shares,price,recorded_at,group_name,currency,original_price,fx_rate) VALUES(?,?,?,?,?,?,?,?,?,?)",
                                   (key, symbol, "buy", count, eur, when, envelope, "USD" if symbol in USD else "EUR", original, rate))
                    db.execute("INSERT INTO paper_positions(user_id,identifier,name,shares,cost,price,quoted_at,group_name,sector) VALUES(?,?,?,?,?,?,0,?,?)",
                               (key, symbol, name, shares, cost, prices.eur(symbol, now)[0], envelope, sector))
            db.executemany("INSERT OR REPLACE INTO paper_snapshots VALUES(?,?,?)", [(key, t, v) for t, v in totals])
            db.executemany("INSERT OR REPLACE INTO paper_asset_snapshots VALUES(?,?,?,?,?)", [(key, s, e, t, v) for e, s, t, v in rows])
    server.forget_user_files(uid)
    print(f"demo account user/user (id {uid}) seeded: {len(REAL)} real envelopes, {len(VIRTUAL)} virtual portfolios, "
          f"{len(totals)} days of history")


if __name__ == "__main__":
    seed()
