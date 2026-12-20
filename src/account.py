"""Account management: profile, password, settings, data reset and deletion."""
import hashlib
import hmac
import re
import secrets
import time
from contextlib import closing

THEMES = ("sauge", "sable", "brume", "aube", "nuit", "minuit", "charbon", "crepuscule")
LANGUAGES = ("fr", "en")
EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")

SCHEMA = """
CREATE TABLE IF NOT EXISTS user_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    theme TEXT NOT NULL DEFAULT 'sauge',
    lang TEXT NOT NULL DEFAULT 'fr',
    first_name TEXT,
    last_name TEXT
);
"""


def migrate(db):
    columns = {row[1] for row in db.execute("PRAGMA table_info(user_settings)")}
    for column in ("first_name", "last_name"):
        if column not in columns:
            db.execute(f"ALTER TABLE user_settings ADD COLUMN {column} TEXT")


def split_name(name):
    parts = (name or "").split(None, 1)
    return (parts[0] if parts else "", parts[1] if len(parts) > 1 else "")


class AccountService:
    def __init__(self, connect, digest, on_reset=None):
        self.connect = connect
        self.digest = digest
        self.on_reset = on_reset or (lambda user_id: None)

    def profile(self, user_id):
        with closing(self.connect()) as db:
            row = db.execute("SELECT id,name,email FROM users WHERE id=?", (user_id,)).fetchone()
            settings = db.execute("SELECT theme,lang,first_name,last_name FROM user_settings WHERE user_id=?", (user_id,)).fetchone()
        if not row:
            return None
        named = settings and (settings["first_name"] or settings["last_name"])
        first, last = (settings["first_name"], settings["last_name"]) if named else split_name(row["name"])
        return {"id": row["id"], "name": row["name"], "email": row["email"], "firstName": first or "", "lastName": last or "",
                "settings": {"theme": settings["theme"] if settings else "sauge", "lang": settings["lang"] if settings else "fr"}}

    def set_settings(self, user_id, data):
        theme, lang = data.get("theme"), data.get("lang")
        if theme is not None and theme not in THEMES:
            raise ValueError("Thème inconnu.")
        if lang is not None and lang not in LANGUAGES:
            raise ValueError("Langue inconnue.")
        with closing(self.connect()) as db, db:
            db.execute("INSERT OR IGNORE INTO user_settings(user_id) VALUES (?)", (user_id,))
            if theme is not None:
                db.execute("UPDATE user_settings SET theme=? WHERE user_id=?", (theme, user_id))
            if lang is not None:
                db.execute("UPDATE user_settings SET lang=? WHERE user_id=?", (lang, user_id))
        return self.profile(user_id)["settings"]

    def update_profile(self, user_id, data):
        first, last = (str(data.get(key) or "").strip() for key in ("firstName", "lastName"))
        email = str(data.get("email") or "").strip().lower()
        if len(first) > 60 or len(last) > 60:
            raise ValueError("Prénom et nom : 60 caractères maximum.")
        with closing(self.connect()) as db, db:
            current = db.execute("SELECT email FROM users WHERE id=?", (user_id,)).fetchone()
            if not current:
                raise ValueError("Compte introuvable.")
            if email != current["email"] and not EMAIL.fullmatch(email):
                raise ValueError("Adresse e-mail invalide.")
            name = " ".join(part for part in (first, last) if part) or email.split("@", 1)[0].replace(".", " ").replace("_", " ").title()
            try:
                db.execute("UPDATE users SET name=?,email=? WHERE id=?", (name, email, user_id))
                db.execute("INSERT OR IGNORE INTO user_settings(user_id) VALUES (?)", (user_id,))
                db.execute("UPDATE user_settings SET first_name=?,last_name=? WHERE user_id=?", (first, last, user_id))
            except Exception as error:
                if "UNIQUE" in str(error):
                    raise ValueError("Un compte existe déjà avec cet e-mail.")
                raise
        return self.profile(user_id)

    def verify(self, db, user_id, password):
        row = db.execute("SELECT salt,password_hash FROM users WHERE id=?", (user_id,)).fetchone()
        if not row or not isinstance(password, str) or not hmac.compare_digest(row["password_hash"], self.digest(password, row["salt"])):
            raise ValueError("Mot de passe actuel incorrect.")

    def change_password(self, user_id, current, new, keep_token_hash=None):
        if not isinstance(new, str) or len(new) < 8:
            raise ValueError("Le nouveau mot de passe doit contenir au moins 8 caractères.")
        if len(new) > 200:
            raise ValueError("Mot de passe trop long.")
        with closing(self.connect()) as db, db:
            self.verify(db, user_id, current)
            salt = secrets.token_bytes(16)
            db.execute("UPDATE users SET salt=?,password_hash=? WHERE id=?", (salt, self.digest(new, salt), user_id))
            db.execute("DELETE FROM sessions WHERE user_id=? AND token_hash IS NOT ?", (user_id, keep_token_hash))

    def _erase(self, db, user_id):
        tables = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        if "paper_books" in tables:
            # Extra virtual portfolios store their own (negative) key in the paper tables' user_id column.
            for (key,) in db.execute("SELECT key FROM paper_books WHERE user_id=? AND key<>?", (user_id, user_id)).fetchall():
                for table in tables:
                    if table.startswith("paper_") and table != "paper_books":
                        db.execute(f'DELETE FROM "{table}" WHERE user_id=?', (key,))
        for table in tables:
            if table in ("users", "sessions", "user_settings"):
                continue
            columns = {row[1] for row in db.execute(f'PRAGMA table_info("{table}")')}
            if "user_id" in columns:
                db.execute(f'DELETE FROM "{table}" WHERE user_id=?', (user_id,))

    def reset(self, user_id, password):
        with closing(self.connect()) as db, db:
            self.verify(db, user_id, password)
            self._erase(db, user_id)
        self.on_reset(user_id)

    def delete(self, user_id, password):
        with closing(self.connect()) as db, db:
            self.verify(db, user_id, password)
            self._erase(db, user_id)
            db.execute("DELETE FROM sessions WHERE user_id=?", (user_id,))
            db.execute("DELETE FROM user_settings WHERE user_id=?", (user_id,))
            db.execute("DELETE FROM users WHERE id=?", (user_id,))
        self.on_reset(user_id)
