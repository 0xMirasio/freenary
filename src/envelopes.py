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
            continue
        names = {r[0] for r in db.execute("SELECT group_name FROM paper_positions WHERE user_id=? UNION SELECT group_name FROM paper_trades WHERE user_id=?", (key, key))}
        for name in names or {DEFAULT_VIRTUAL}:
            if name and name.strip():
                db.execute("INSERT OR IGNORE INTO paper_envelopes VALUES(?,?,?)", (key, name.strip(), now))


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
    db.execute(f"INSERT INTO {envelopes} VALUES(?,?,?)", (owner, name, int(time.time() * 1000)))
    return name


def ensure(db, kind, owner, name):
    envelopes, _ = table(kind)
    if name and name.strip():
        db.execute(f"INSERT OR IGNORE INTO {envelopes} VALUES(?,?,?)", (owner, name.strip(), int(time.time() * 1000)))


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
