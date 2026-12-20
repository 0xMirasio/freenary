"""Whole-profile backup: one JSON document a user can download and import back.

The format is table based so it follows the schema: every table with a user_id column is
dumped (secrets such as sessions and news tokens excepted). Virtual portfolios (paper_*
tables) are keyed by book; on import they receive fresh keys, and integer row ids are
reallocated so a backup can be restored on any server.
"""
import json
import time

FORMAT = "freenary-backup"
VERSION = 1
SKIPPED = {"users", "sessions", "news_tokens", "ai_tokens", "paper_books"}
MAX_ROWS = 2_000_000


def _tables(db):
    tables = {}
    for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"):
        columns = [row[1] for row in db.execute(f'PRAGMA table_info("{name}")')]
        if "user_id" in columns and name not in SKIPPED:
            tables[name] = columns
    return tables


def _is_paper(table):
    return table.startswith("paper_")


def export_profile(db, user_id, app_version=""):
    books = [dict(row) for row in db.execute(
        "SELECT key,name,created_at FROM paper_books WHERE user_id=? ORDER BY created_at,key", (user_id,))]
    keys = [book["key"] for book in books]
    dump = {}
    for table, columns in _tables(db).items():
        owners = keys if _is_paper(table) else [user_id]
        rows = []
        for owner in owners:
            order = " ORDER BY id" if "id" in columns else ""
            rows += [list(row) for row in db.execute(f'SELECT * FROM "{table}" WHERE user_id=?{order}', (owner,))]
        if rows:
            dump[table] = {"columns": columns, "rows": rows}
    profile = db.execute("SELECT name FROM users WHERE id=?", (user_id,)).fetchone()
    return {"format": FORMAT, "version": VERSION, "appVersion": app_version,
            "exportedAt": int(time.time() * 1000), "profile": {"name": profile[0] if profile else ""},
            "books": books, "tables": dump}


def _validate(backup):
    if not isinstance(backup, dict) or backup.get("format") != FORMAT:
        raise ValueError("Ce fichier n’est pas une sauvegarde Freenary.")
    if not isinstance(backup.get("version"), int) or backup["version"] > VERSION:
        raise ValueError("Cette sauvegarde vient d’une version plus récente de Freenary.")
    books, tables = backup.get("books", []), backup.get("tables", {})
    if not isinstance(books, list) or not isinstance(tables, dict):
        raise ValueError("Sauvegarde invalide.")
    total = 0
    for table, data in tables.items():
        if not isinstance(table, str) or not isinstance(data, dict):
            raise ValueError("Sauvegarde invalide.")
        columns, rows = data.get("columns"), data.get("rows")
        if not isinstance(columns, list) or not isinstance(rows, list) or "user_id" not in columns:
            raise ValueError(f"Table « {table} » invalide dans la sauvegarde.")
        total += len(rows)
        for row in rows:
            if not isinstance(row, list) or len(row) != len(columns) or \
                    any(value is not None and not isinstance(value, (int, float, str)) for value in row):
                raise ValueError(f"Ligne invalide dans la table « {table} ».")
    if total > MAX_ROWS:
        raise ValueError("Sauvegarde trop volumineuse.")
    for book in books:
        if not isinstance(book, dict) or not isinstance(book.get("key"), int) or not isinstance(book.get("name"), str):
            raise ValueError("Portefeuille virtuel invalide dans la sauvegarde.")
    return books, tables


def import_profile(db, user_id, backup, erase):
    """Replace every data of user_id with the backup. db must be inside a transaction."""
    books, tables = _validate(backup)
    local = _tables(db)
    erase(db, user_id)
    db.execute("DELETE FROM user_settings WHERE user_id=?", (user_id,))
    # Books: the first keeps the user's own id, the others get fresh negative keys.
    mapping = {}
    lowest = min(db.execute("SELECT MIN(key) FROM paper_books").fetchone()[0] or 0, 0)
    now = int(time.time() * 1000)
    for index, book in enumerate(books):
        if index == 0:
            key = user_id
        else:
            lowest -= 1
            key = lowest
        mapping[book["key"]] = key
        created = book.get("created_at") if isinstance(book.get("created_at"), int) else now
        db.execute("INSERT INTO paper_books(key,user_id,name,created_at) VALUES(?,?,?,?)",
                   (key, user_id, book["name"].strip()[:60] or f"Virtuel {index + 1}", created))
    folders = {}
    for table in sorted(tables, key=lambda name: name != "trading_folders"):
        if table not in local:
            continue
        columns = tables[table]["columns"]
        keep = [i for i, column in enumerate(columns) if column in local[table] and not (column == "id" and table != "trading_folders")]
        names = [columns[i] for i in keep]
        owner = columns.index("user_id")
        for row in tables[table]["rows"]:
            values = [row[i] for i in keep]
            if _is_paper(table):
                if row[owner] not in mapping:
                    continue
                values[names.index("user_id")] = mapping[row[owner]]
            else:
                values[names.index("user_id")] = user_id
            if table == "trading_folders":
                old_id = values.pop(names.index("id"))
                cursor = db.execute(f'INSERT INTO "{table}"({",".join(n for n in names if n != "id")}) VALUES({",".join("?" * (len(names) - 1))})', values)
                folders[old_id] = cursor.lastrowid
                continue
            db.execute(f'INSERT OR REPLACE INTO "{table}"({",".join(names)}) VALUES({",".join("?" * len(names))})', values)
    # Saved views name virtual portfolios by key: follow the new keys.
    if "view_state" in local:
        remap = lambda value: str(mapping.get(int(value), value)) if str(value).lstrip("-").isdigit() else value
        for key, value in db.execute("SELECT key,value FROM view_state WHERE user_id=? AND key IN ('virtual.book','comparison.books')", (user_id,)).fetchall():
            try:
                saved = json.loads(value)
            except ValueError:
                continue
            saved = ",".join(remap(item) for item in str(saved).split(",") if item) if key == "comparison.books" else remap(saved)
            db.execute("UPDATE view_state SET value=? WHERE user_id=? AND key=?", (json.dumps(saved), user_id, key))
    # Folder ids were reallocated: point nested folders and ordered trackers to the new ones.
    for old, new in folders.items():
        db.execute("UPDATE trading_folders SET parent_id=? WHERE user_id=? AND parent_id=? AND id<>?", (-new, user_id, old, new))
        db.execute("UPDATE trading_order SET parent_id=? WHERE user_id=? AND parent_id=?", (-new, user_id, old))
    db.execute("UPDATE trading_folders SET parent_id=-parent_id WHERE user_id=? AND parent_id<0", (user_id,))
    db.execute("UPDATE trading_order SET parent_id=-parent_id WHERE user_id=? AND parent_id<0", (user_id,))
    return {"books": len(books), "rows": sum(len(data["rows"]) for name, data in tables.items() if name in local)}
