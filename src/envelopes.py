"""Envelopes (PEA, CTO…) and cash deposits, for the real portfolio and every virtual portfolio.

An operation or a deposit needs an existing envelope. Real envelopes belong to the user (real_envelopes,
real_deposits); virtual ones to a virtual book (paper_envelopes, paper_deposits, keyed by the book like every
paper_* table, so book deletion and the profile backup handle them). Deposits recorded before v1.5.2 do not exist:
those portfolios start with 0 € deposited.
"""
import re
import time

SCHEMA = """
CREATE TABLE IF NOT EXISTS real_envelopes (
    user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, name));
CREATE TABLE IF NOT EXISTS real_deposits (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), group_name TEXT NOT NULL,
    amount REAL NOT NULL, recorded_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS paper_envelopes (
    user_id INTEGER NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, name));
CREATE TABLE IF NOT EXISTS paper_deposits (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, group_name TEXT NOT NULL,
    amount REAL NOT NULL, recorded_at INTEGER NOT NULL);
"""
DEFAULT_VIRTUAL = "Virtuel"


def envelope_name(value):
    name = re.sub(r"\s+", " ", str(value or "")).strip()
    if not name:
        raise ValueError("Indiquez un nom d’enveloppe.")
    if len(name) > 60:
        raise ValueError("Nom d’enveloppe : 60 caractères maximum.")
    if name.casefold() in ("liquidités", "liquidites"):
        raise ValueError("Ce nom est réservé.")
    return name


def table(kind):
    return ("real_envelopes", "real_deposits") if kind == "real" else ("paper_envelopes", "paper_deposits")


def migrate(db, real_groups):
    """Create the envelopes already in use. real_groups(user_id) gives the envelopes of a user's real CSV."""
    columns = {row[1] for row in db.execute("PRAGMA table_info(paper_envelopes)")}
    for column in ("cash", "cash_usd"):  # v1.5.3: virtual liquidity belongs to an envelope
        if column not in columns:
            db.execute(f"ALTER TABLE paper_envelopes ADD COLUMN {column} REAL NOT NULL DEFAULT 0")
    now = int(time.time() * 1000)
    users = [r[0] for r in db.execute("SELECT user_id FROM portfolios UNION SELECT user_id FROM real_trades")]
    for user_id in users:
        if db.execute("SELECT 1 FROM real_envelopes WHERE user_id=?", (user_id,)).fetchone():
            continue
        names = set(real_groups(user_id)) | {r[0] for r in db.execute("SELECT DISTINCT group_name FROM real_trades WHERE user_id=?", (user_id,))}
        for name in names:
            if name and name.strip():
                db.execute("INSERT OR IGNORE INTO real_envelopes VALUES(?,?,?)", (user_id, name.strip(), now))
    for (key,) in db.execute("SELECT user_id FROM paper_accounts").fetchall():
        if db.execute("SELECT 1 FROM paper_envelopes WHERE user_id=?", (key,)).fetchone():
            reconcile_virtual(db, key)
            continue
        names = {r[0] for r in db.execute("SELECT group_name FROM paper_positions WHERE user_id=? UNION SELECT group_name FROM paper_trades WHERE user_id=?", (key, key))}
        for name in names or {DEFAULT_VIRTUAL}:
            if name and name.strip():
                db.execute("INSERT OR IGNORE INTO paper_envelopes(user_id,name,created_at) VALUES(?,?,?)", (key, name.strip(), now))
        reconcile_virtual(db, key)
    for (key,) in db.execute("SELECT user_id FROM paper_accounts").fetchall():
        backfill_virtual_cash(db, key)


def names(db, kind, owner):
    envelopes, _ = table(kind)
    return [r[0] for r in db.execute(f"SELECT name FROM {envelopes} WHERE user_id=? ORDER BY name COLLATE NOCASE", (owner,))]


def require(db, kind, owner, name):
    """The stored spelling of an existing envelope, else a clear error."""
    wanted = re.sub(r"\s+", " ", str(name or "")).strip()
    for existing in names(db, kind, owner):
        if existing == wanted or existing.casefold() == wanted.casefold():
            return existing
    if not wanted:
        raise ValueError("Choisissez une enveloppe.")
    raise ValueError(f"L’enveloppe « {wanted} » n’existe pas. Créez-la dans Gestion.")


def create(db, kind, owner, name):
    name = envelope_name(name)
    envelopes, _ = table(kind)
    if any(existing.casefold() == name.casefold() for existing in names(db, kind, owner)):
        raise ValueError(f"L’enveloppe « {name} » existe déjà.")
    db.execute(f"INSERT INTO {envelopes}(user_id,name,created_at) VALUES(?,?,?)", (owner, name, int(time.time() * 1000)))
    return name


def ensure(db, kind, owner, name):
    envelopes, _ = table(kind)
    if name and name.strip():
        db.execute(f"INSERT OR IGNORE INTO {envelopes}(user_id,name,created_at) VALUES(?,?,?)", (owner, name.strip(), int(time.time() * 1000)))


def deposits(db, kind, owner):
    _, deposits_table = table(kind)
    return [{"time": r[0], "amount": r[1], "group": r[2]} for r in db.execute(
        f"SELECT recorded_at,amount,group_name FROM {deposits_table} WHERE user_id=? ORDER BY recorded_at,id", (owner,))]


def record_deposit(db, kind, owner, group, amount, at=None):
    _, deposits_table = table(kind)
    db.execute(f"INSERT INTO {deposits_table}(user_id,group_name,amount,recorded_at) VALUES(?,?,?,?)",
               (owner, group, amount, at or int(time.time() * 1000)))


def rename_rows(db, kind, owner, old, new):
    """Rename an envelope everywhere its name is stored, so its history continues under the new name."""
    if kind == "real":
        db.execute("UPDATE real_envelopes SET name=? WHERE user_id=? AND name=?", (new, owner, old))
        db.execute("UPDATE real_deposits SET group_name=? WHERE user_id=? AND group_name=?", (new, owner, old))
        db.execute("UPDATE real_trades SET group_name=? WHERE user_id=? AND group_name=?", (new, owner, old))
        db.execute("UPDATE OR IGNORE asset_snapshots SET asset_key=?||substr(asset_key,?) WHERE user_id=? AND asset_key LIKE ? ESCAPE '\\'",
                   (new, len(old) + 1, owner, old.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "|%"))
    else:
        for name in ("paper_envelopes",):
            db.execute(f"UPDATE {name} SET name=? WHERE user_id=? AND name=?", (new, owner, old))
        for name in ("paper_deposits", "paper_trades"):
            db.execute(f"UPDATE {name} SET group_name=? WHERE user_id=? AND group_name=?", (new, owner, old))
        for name in ("paper_positions", "paper_asset_snapshots"):
            db.execute(f"UPDATE OR IGNORE {name} SET group_name=? WHERE user_id=? AND group_name=?", (new, owner, old))


# ---------- liquidity of virtual envelopes (v1.5.3) ----------
# Each virtual envelope holds its own EUR and USD cash; paper_accounts.cash / cash_usd stay the totals.

def sync_virtual(db, key):
    db.execute("UPDATE paper_accounts SET cash=(SELECT COALESCE(SUM(cash),0) FROM paper_envelopes WHERE user_id=?),"
               "cash_usd=(SELECT COALESCE(SUM(cash_usd),0) FROM paper_envelopes WHERE user_id=?) WHERE user_id=?", (key, key, key))


def reconcile_virtual(db, key):
    """Cash not yet assigned to an envelope (data before v1.5.3) goes to "Virtuel", created if needed."""
    account = db.execute("SELECT cash,cash_usd FROM paper_accounts WHERE user_id=?", (key,)).fetchone()
    if not account:
        return
    total = db.execute("SELECT COALESCE(SUM(cash),0),COALESCE(SUM(cash_usd),0) FROM paper_envelopes WHERE user_id=?", (key,)).fetchone()
    eur, usd = account[0] - total[0], account[1] - total[1]
    if abs(eur) < 1e-9 and abs(usd) < 1e-9:
        return
    existing = names(db, "virtual", key)
    target = DEFAULT_VIRTUAL if DEFAULT_VIRTUAL in existing else (existing[0] if existing else DEFAULT_VIRTUAL)
    ensure(db, "virtual", key, target)
    db.execute("UPDATE paper_envelopes SET cash=MAX(0,cash+?),cash_usd=MAX(0,cash_usd+?) WHERE user_id=? AND name=?", (eur, usd, key, target))
    sync_virtual(db, key)


def virtual_cash(db, key, name):
    row = db.execute("SELECT cash,cash_usd FROM paper_envelopes WHERE user_id=? AND name=?", (key, name)).fetchone()
    return (row[0], row[1]) if row else (0.0, 0.0)


def add_virtual_cash(db, key, name, eur=0.0, usd=0.0):
    ensure(db, "virtual", key, name)
    db.execute("UPDATE paper_envelopes SET cash=MAX(0,cash+?),cash_usd=MAX(0,cash_usd+?) WHERE user_id=? AND name=?", (eur, usd, key, name))
    sync_virtual(db, key)


def set_virtual_cash(db, key, name, currency, amount):
    column = "cash" if currency == "EUR" else "cash_usd"
    db.execute(f"UPDATE paper_envelopes SET {column}=? WHERE user_id=? AND name=?", (amount, key, name))
    sync_virtual(db, key)


def backfill_virtual_cash(db, key):
    """Before v1.5.3 the history of a virtual portfolio had no cash per envelope: an envelope's curve showed its
    positions only (a false low while the money was still in cash). Rebuild it once from each snapshot:
    cash = portfolio value - positions recorded then, held by the default envelope (cash was not split)."""
    if db.execute("SELECT 1 FROM paper_asset_snapshots WHERE user_id=? AND identifier LIKE 'LIQUIDITY%' LIMIT 1", (key,)).fetchone():
        return
    existing = names(db, "virtual", key)
    target = DEFAULT_VIRTUAL if DEFAULT_VIRTUAL in existing else (existing[0] if existing else None)
    if target is None:
        return
    db.execute("""INSERT OR IGNORE INTO paper_asset_snapshots(user_id,identifier,group_name,recorded_at,value)
        SELECT s.user_id,'LIQUIDITY_EURO',?,s.recorded_at,
               MAX(0, s.value - COALESCE((SELECT SUM(a.value) FROM paper_asset_snapshots a WHERE a.user_id=s.user_id AND a.recorded_at=s.recorded_at),0))
        FROM paper_snapshots s WHERE s.user_id=?""", (target, key))
