"""Private ISINs: instruments the site does not track (employee savings funds, unlisted holdings…).

The user names them freely when adding an operation; the site gives them an identifier "PRIV-<SLUG>" and never looks
for a quote: their price (in EUR) is changed by hand. They are shared by the real portfolio and the virtual ones of a
user, and are part of the profile backup (the table has a user_id column).
"""
import re
import time
import unicodedata

SCHEMA = """
CREATE TABLE IF NOT EXISTS private_assets (
    user_id INTEGER NOT NULL REFERENCES users(id),
    identifier TEXT NOT NULL,
    name TEXT NOT NULL,
    price REAL NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, identifier)
);
"""
PREFIX = "PRIV-"
MAX_ID = 40


def is_private(identifier):
    return str(identifier or "").upper().startswith(PREFIX)


def clean_name(value):
    name = re.sub(r"\s+", " ", str(value or "")).strip()
    if not name:
        raise ValueError("Indiquez le nom de l’ISIN privé.")
    if len(name) > 60:
        raise ValueError("Nom de l’ISIN privé : 60 caractères maximum.")
    return name


def slug(name):
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    return re.sub(r"[^A-Z0-9]+", "-", ascii_name.upper()).strip("-") or "FONDS"


def make_identifier(name, number=1):
    """PRIV-<SLUG>, shortened to MAX_ID characters; number > 1 adds a "-N" suffix that still fits."""
    suffix = "" if number == 1 else f"-{number}"
    return (PREFIX + slug(name))[: MAX_ID - len(suffix)].rstrip("-") + suffix


def all_for(db, user_id):
    return {row[0]: {"name": row[1], "price": row[2], "updated_at": row[3]} for row in db.execute(
        "SELECT identifier,name,price,updated_at FROM private_assets WHERE user_id=?", (user_id,))}


def find_by_name(db, user_id, name):
    wanted = clean_name(name).casefold()
    for identifier, asset in all_for(db, user_id).items():
        if asset["name"].casefold() == wanted:
            return identifier
    return None


def ensure(db, user_id, name, price):
    """The identifier of the private ISIN called name; created with price (EUR) as its first price when new."""
    name = clean_name(name)
    existing = find_by_name(db, user_id, name)
    if existing:
        return existing
    taken = set(all_for(db, user_id))
    number = 1
    while make_identifier(name, number) in taken:
        number += 1
    identifier = make_identifier(name, number)
    db.execute("INSERT INTO private_assets VALUES(?,?,?,?,?)", (user_id, identifier, name, price, int(time.time() * 1000)))
    return identifier


def set_price(db, user_id, identifier, price):
    if not db.execute("UPDATE private_assets SET price=?,updated_at=? WHERE user_id=? AND identifier=?",
                      (price, int(time.time() * 1000), user_id, identifier)).rowcount:
        raise ValueError("ISIN privé introuvable.")


def delete(db, user_id, identifier):
    if not db.execute("DELETE FROM private_assets WHERE user_id=? AND identifier=?", (user_id, identifier)).rowcount:
        raise ValueError("ISIN privé introuvable.")
