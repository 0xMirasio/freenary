"""Per-user chart preferences, drawings and watchlist organization."""
import math
from contextlib import closing

from paper import identifier_value

SCHEMA = """
CREATE TABLE IF NOT EXISTS trading_preferences (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    trend INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS trading_folders (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    parent_id INTEGER,
    position INTEGER NOT NULL,
    collapsed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS trading_order (
    user_id INTEGER NOT NULL REFERENCES users(id),
    identifier TEXT NOT NULL,
    parent_id INTEGER,
    position INTEGER NOT NULL,
    PRIMARY KEY (user_id, identifier)
);
CREATE TABLE IF NOT EXISTS trading_zones (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    identifier TEXT NOT NULL,
    start_time INTEGER NOT NULL,
    end_time INTEGER NOT NULL,
    low REAL NOT NULL,
    high REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS trading_measures (
    user_id INTEGER NOT NULL REFERENCES users(id),
    identifier TEXT NOT NULL,
    start_time INTEGER NOT NULL,
    start_price REAL NOT NULL,
    end_time INTEGER NOT NULL,
    end_price REAL NOT NULL,
    short INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, identifier)
);
CREATE INDEX IF NOT EXISTS trading_zones_instrument ON trading_zones(user_id,identifier);
"""


class TradingWorkspace:
    def __init__(self, connect, instruments):
        self.connect = connect
        self.instruments = instruments

    def state(self, user_id):
        instruments = self.instruments(user_id)
        with closing(self.connect()) as db:
            preference = db.execute("SELECT trend FROM trading_preferences WHERE user_id=?", (user_id,)).fetchone()
            folders = [dict(row) for row in db.execute(
                "SELECT id,name,parent_id AS parent,position,collapsed FROM trading_folders WHERE user_id=?",
                (user_id,),
            )]
            order = {row["identifier"]: row for row in db.execute(
                "SELECT identifier,parent_id,position FROM trading_order WHERE user_id=?", (user_id,),
            )}
        for item in instruments:
            saved = order.get(item["identifier"])
            item.update(parent=saved["parent_id"] if saved else None,
                        position=saved["position"] if saved else None)
        return {"instruments": instruments, "folders": folders, "trend": bool(preference and preference["trend"])}

    def preference(self, user_id, value):
        if not isinstance(value, bool):
            raise ValueError("Préférence invalide.")
        with closing(self.connect()) as db, db:
            db.execute("INSERT INTO trading_preferences(user_id,trend) VALUES (?,?) "
                       "ON CONFLICT(user_id) DO UPDATE SET trend=excluded.trend", (user_id, int(value)))
        return {"trend": value}

    def organize(self, user_id, data):
        identifiers = {item["identifier"] for item in self.instruments(user_id)}
        action = data.get("action")
        if not isinstance(action, str):
            raise ValueError("Action de liste inconnue.")
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            folders = {row["id"]: dict(row) for row in db.execute(
                "SELECT * FROM trading_folders WHERE user_id=?", (user_id,)
            )}
            items = self._items(db, user_id, folders, identifiers)
            if action == "create":
                if len(folders) >= 100:
                    raise ValueError("Limite de 100 dossiers.")
                parent = self._parent(data.get("parent"), folders)
                name = self._name(data.get("name"))
                position = max((item["position"] or 0 for item in items.values() if item["parent"] == parent), default=0) + 1
                db.execute("INSERT INTO trading_folders(user_id,name,parent_id,position) VALUES (?,?,?,?)",
                           (user_id, name, parent, position))
            elif action == "move":
                self._move(db, user_id, data, folders, items)
            elif action in {"rename", "collapse", "delete"}:
                folder = self._parent(data.get("id"), folders)
                if folder is None:
                    raise ValueError("Dossier introuvable.")
                if action == "rename":
                    db.execute("UPDATE trading_folders SET name=? WHERE user_id=? AND id=?",
                               (self._name(data.get("name")), user_id, folder))
                elif action == "collapse":
                    if not isinstance(data.get("collapsed"), bool):
                        raise ValueError("État du dossier invalide.")
                    db.execute("UPDATE trading_folders SET collapsed=? WHERE user_id=? AND id=?",
                               (int(data["collapsed"]), user_id, folder))
                else:
                    self._delete_folder(db, user_id, folder, folders, items)
            else:
                raise ValueError("Action de liste inconnue.")
        return self.state(user_id)

    @staticmethod
    def _name(value):
        if not isinstance(value, str) or not 1 <= len(value.strip()) <= 60:
            raise ValueError("Le nom du dossier doit contenir entre 1 et 60 caractères.")
        return value.strip()

    @staticmethod
    def _parent(value, folders):
        if value is not None and (type(value) is not int or value not in folders):
            raise ValueError("Dossier introuvable.")
        return value

    @staticmethod
    def _items(db, user_id, folders, identifiers):
        items = {
            f"folder:{key}": {"parent": row["parent_id"], "position": row["position"], "label": row["name"]}
            for key, row in folders.items()
        }
        placed = {row["identifier"]: row for row in db.execute(
            "SELECT identifier,parent_id,position FROM trading_order WHERE user_id=?", (user_id,)
        )}
        for identifier in identifiers:
            row = placed.get(identifier)
            items[f"tracker:{identifier}"] = {"parent": row["parent_id"] if row else None,
                                               "position": row["position"] if row else None,
                                               "label": identifier}
        return items

    @staticmethod
    def _siblings(items, parent):
        def key(node):
            item = items[node]
            return (item["position"] is None, item["position"] or 0, item["label"].casefold(), node)
        return sorted((node for node, item in items.items() if item["parent"] == parent), key=key)

    @staticmethod
    def _save_order(db, user_id, parent, siblings):
        for position, node in enumerate(siblings):
            kind, identifier = node.split(":", 1)
            if kind == "folder":
                db.execute("UPDATE trading_folders SET parent_id=?,position=? WHERE user_id=? AND id=?",
                           (parent, position, user_id, int(identifier)))
            else:
                db.execute("INSERT INTO trading_order VALUES (?,?,?,?) ON CONFLICT(user_id,identifier) "
                           "DO UPDATE SET parent_id=excluded.parent_id,position=excluded.position",
                           (user_id, identifier, parent, position))

    def _move(self, db, user_id, data, folders, items):
        node = data.get("node")
        if not isinstance(node, str) or node not in items:
            raise ValueError("Élément introuvable.")
        parent = self._parent(data.get("parent"), folders)
        before = data.get("before")
        ancestor = parent
        while ancestor is not None:
            if node == f"folder:{ancestor}":
                raise ValueError("Impossible de déplacer un dossier dans l’un de ses sous-dossiers.")
            ancestor = folders[ancestor]["parent_id"]
        old_parent = items[node]["parent"]
        siblings = self._siblings(items, parent)
        if before == node:
            return
        if before is not None and (not isinstance(before, str) or before not in siblings):
            raise ValueError("L’ordre de la liste a changé. Réessayez.")
        if node in siblings:
            siblings.remove(node)
        siblings.insert(siblings.index(before) if before else len(siblings), node)
        self._save_order(db, user_id, parent, siblings)
        if old_parent != parent:
            self._save_order(db, user_id, old_parent, [entry for entry in self._siblings(items, old_parent) if entry != node])

    def _delete_folder(self, db, user_id, folder, folders, items):
        parent = folders[folder]["parent_id"]
        siblings = self._siblings(items, parent)
        index = siblings.index(f"folder:{folder}")
        siblings[index:index + 1] = self._siblings(items, folder)
        self._save_order(db, user_id, parent, siblings)
        # Hidden trackers and sold holdings can still have a saved placement.
        db.execute("UPDATE trading_order SET parent_id=?,position=2147483647 WHERE user_id=? AND parent_id=?",
                   (parent, user_id, folder))
        db.execute("DELETE FROM trading_folders WHERE user_id=? AND id=?", (user_id, folder))

    def drawings(self, user_id, raw_identifier):
        identifier = identifier_value(raw_identifier)
        with closing(self.connect()) as db:
            return [dict(row) for row in db.execute(
                "SELECT id,start_time AS start,end_time AS end,low,high FROM trading_zones "
                "WHERE user_id=? AND identifier=? ORDER BY id", (user_id, identifier),
            )]

    def measure(self, user_id, raw_identifier):
        identifier = identifier_value(raw_identifier)
        with closing(self.connect()) as db:
            row = db.execute("SELECT * FROM trading_measures WHERE user_id=? AND identifier=?", (user_id, identifier)).fetchone()
        if not row:
            return None
        return {"start": {"time": row["start_time"], "price": row["start_price"]},
                "end": {"time": row["end_time"], "price": row["end_price"]}, "short": bool(row["short"])}

    def change_measure(self, user_id, data):
        identifier = identifier_value(data.get("identifier"))
        if identifier not in {item["identifier"] for item in self.instruments(user_id)}:
            raise ValueError("Cet instrument ne figure pas dans votre liste.")
        with closing(self.connect()) as db, db:
            if data.get("remove") is True:
                db.execute("DELETE FROM trading_measures WHERE user_id=? AND identifier=?", (user_id, identifier))
                return None
            points = []
            for key in ("start", "end"):
                point = data.get(key)
                if not isinstance(point, dict):
                    raise ValueError("Mesure invalide.")
                time, price = point.get("time"), point.get("price")
                if type(time) is not int or not 0 <= time <= 7258118400:
                    raise ValueError("Dates de la mesure invalides.")
                if type(price) not in (float, int) or not math.isfinite(price) or not 0 < price <= 1e12:
                    raise ValueError("Les prix de la mesure doivent être positifs.")
                points.append((time, float(price)))
            if not isinstance(data.get("short"), bool):
                raise ValueError("Sens de la mesure invalide.")
            db.execute("INSERT INTO trading_measures VALUES (?,?,?,?,?,?,?) ON CONFLICT(user_id,identifier) DO UPDATE SET "
                       "start_time=excluded.start_time,start_price=excluded.start_price,end_time=excluded.end_time,"
                       "end_price=excluded.end_price,short=excluded.short",
                       (user_id, identifier, points[0][0], points[0][1], points[1][0], points[1][1], int(data["short"])))
        return self.measure(user_id, identifier)

    def change_drawing(self, user_id, data):
        identifier = identifier_value(data.get("identifier"))
        if identifier not in {item["identifier"] for item in self.instruments(user_id)}:
            raise ValueError("Cet instrument ne figure pas dans votre liste.")
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if data.get("remove") is True:
                drawing = data.get("id")
                if type(drawing) is not int:
                    raise ValueError("Zone introuvable.")
                db.execute("DELETE FROM trading_zones WHERE user_id=? AND identifier=? AND id=?",
                           (user_id, identifier, drawing))
            else:
                start, end = data.get("start"), data.get("end")
                if not all(type(value) is int and 0 <= value <= 7258118400 for value in (start, end)):
                    raise ValueError("Dates de la zone invalides.")
                low, high = data.get("low"), data.get("high")
                if not all(type(value) in (float, int) and math.isfinite(value) and 0 < value <= 1e12 for value in (low, high)) or low >= high:
                    raise ValueError("Les deux prix doivent être positifs et différents.")
                count = db.execute("SELECT COUNT(*) FROM trading_zones WHERE user_id=? AND identifier=?",
                                   (user_id, identifier)).fetchone()[0]
                if count >= 200:
                    raise ValueError("Limite de 200 zones par instrument.")
                db.execute("INSERT INTO trading_zones(user_id,identifier,start_time,end_time,low,high) VALUES (?,?,?,?,?,?)",
                           (user_id, identifier, min(start, end), max(start, end), low, high))
        return self.drawings(user_id, identifier)
