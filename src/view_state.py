"""Per-user view state: the chart ranges, tabs and selections a user left each page with.

Stored in the database (table view_state, one row per key) so it follows the user across devices and is part of
the profile backup, which dumps every table with a user_id column.
"""
import json
import re
import time
from contextlib import closing

SCHEMA = """
CREATE TABLE IF NOT EXISTS view_state (
    user_id INTEGER NOT NULL REFERENCES users(id),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
);
"""
KEY = re.compile(r"[A-Za-z0-9_.:\-]{1,80}")
MAX_KEYS = 300
MAX_VALUE = 2000


class ViewStateService:
    def __init__(self, connect):
        self.connect = connect

    def state(self, user_id):
        with closing(self.connect()) as db:
            rows = db.execute("SELECT key,value FROM view_state WHERE user_id=?", (user_id,)).fetchall()
        result = {}
        for key, value in rows:
            try:
                result[key] = json.loads(value)
            except ValueError:
                continue
        return result

    def update(self, user_id, changes):
        """Save changes {key: value}; a null value forgets the key."""
        if not isinstance(changes, dict) or len(changes) > 50:
            raise ValueError("État de vue invalide.")
        now = int(time.time() * 1000)
        with closing(self.connect()) as db, db:
            for key, value in changes.items():
                if not isinstance(key, str) or not KEY.fullmatch(key):
                    raise ValueError("Clé de vue invalide.")
                if value is None:
                    db.execute("DELETE FROM view_state WHERE user_id=? AND key=?", (user_id, key))
                    continue
                text = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
                if len(text) > MAX_VALUE:
                    raise ValueError("Valeur de vue trop longue.")
                db.execute("INSERT INTO view_state VALUES(?,?,?,?) ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                           (user_id, key, text, now))
            count = db.execute("SELECT COUNT(*) FROM view_state WHERE user_id=?", (user_id,)).fetchone()[0]
            if count > MAX_KEYS:  # forget the oldest choices
                db.execute("DELETE FROM view_state WHERE user_id=? AND key IN (SELECT key FROM view_state WHERE user_id=? ORDER BY updated_at LIMIT ?)",
                           (user_id, user_id, count - MAX_KEYS))
        return self.state(user_id)
