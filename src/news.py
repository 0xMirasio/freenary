"""News feed: per-user API tokens, tracked ISINs, article storage and the scheduled-task prompt."""
import hashlib
import re
from pathlib import Path
import hmac
import secrets
import time
from contextlib import closing

from paper import CASH_CURRENCIES, identifier_value

PROMPT_TEMPLATES = {code: Path(__file__).with_name(name).read_text(encoding="utf-8")
                    for code, name in (("fr", "news_prompt.md"), ("en", "news_prompt_en.md"))}
PROMPT_TEMPLATE = PROMPT_TEMPLATES["fr"]
SENTIMENTS = ("bullish", "neutral", "bearish")
PAGE_SIZE = 50
MAX_TOKENS = 10
MAX_TRACKED = 100
MAX_TITLE = 200
MAX_CONTENT = 20000
MAX_BATCH = 20

SCHEMA = """
CREATE TABLE IF NOT EXISTS news_tokens (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    token TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS news_tracked (
    user_id INTEGER NOT NULL REFERENCES users(id),
    identifier TEXT NOT NULL,
    PRIMARY KEY (user_id, identifier)
);
CREATE TABLE IF NOT EXISTS news_articles (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    identifier TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 3,
    sentiment TEXT NOT NULL DEFAULT 'neutral',
    UNIQUE (user_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS news_articles_user_date ON news_articles(user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS news_articles_instrument ON news_articles(user_id, identifier, created_at DESC);
"""

DEFAULT_TIME = "08:00"
TIME_PATTERN = re.compile(r"([01]\d|2[0-3]):[0-5]\d")


def schedule_text(lang, at):
    if lang == "en":
        return f"once a day at {at}, Paris time; each run covers the previous day only"
    return f"une fois par jour à {at.replace(':', 'h')}, heure de Paris ; chaque exécution ne couvre que la veille"


def migrate(db):
    columns = {row[1] for row in db.execute("PRAGMA table_info(news_articles)")}
    if "score" not in columns:
        db.execute("ALTER TABLE news_articles ADD COLUMN score INTEGER NOT NULL DEFAULT 3")
    if "sentiment" not in columns:
        db.execute("ALTER TABLE news_articles ADD COLUMN sentiment TEXT NOT NULL DEFAULT 'neutral'")


def token_digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def clean_text(value, label, limit):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label} requis.")
    value = value.replace("\r\n", "\n").replace("\x00", "").strip()
    if len(value) > limit:
        raise ValueError(f"{label} trop long (maximum {limit} caractères).")
    return value


class NewsService:
    def __init__(self, connect, instruments):
        self.connect = connect
        self.instruments = instruments

    # ---- configuration (session user) ----
    def config(self, user_id):
        with closing(self.connect()) as db:
            tokens = [{"id": row["id"], "name": row["name"], "preview": row["token"][:8] + "…" + row["token"][-4:],
                       "createdAt": row["created_at"], "lastUsedAt": row["last_used_at"]}
                      for row in db.execute("SELECT * FROM news_tokens WHERE user_id=? ORDER BY id", (user_id,))]
            tracked = [row["identifier"] for row in db.execute(
                "SELECT identifier FROM news_tracked WHERE user_id=? ORDER BY identifier", (user_id,))]
            counts = {row["identifier"]: row["total"] for row in db.execute(
                "SELECT identifier,COUNT(*) AS total FROM news_articles WHERE user_id=? GROUP BY identifier", (user_id,))}
        known = {item["identifier"]: item for item in self.instruments(user_id)}  # same list and order as TradingView
        for identifier in tracked:
            known.setdefault(identifier, {"identifier": identifier, "name": None, "sources": ["Ajouté"]})
        instruments = [{"identifier": item["identifier"], "name": item.get("name"), "symbol": item.get("symbol"),
                        "sources": item.get("sources", []),
                        "tracked": item["identifier"] in tracked, "articles": counts.get(item["identifier"], 0)}
                       for item in known.values()]
        return {"tokens": tokens, "instruments": instruments, "defaultTime": DEFAULT_TIME}

    def set_tracked(self, user_id, identifiers):
        if not isinstance(identifiers, list):
            raise ValueError("Liste d’instruments invalide.")
        values = sorted({identifier_value(item) for item in identifiers})
        if len(values) > MAX_TRACKED:
            raise ValueError(f"Limite de {MAX_TRACKED} instruments suivis.")
        if any(value in CASH_CURRENCIES for value in values):
            raise ValueError("Les liquidités ne sont pas un instrument coté.")
        with closing(self.connect()) as db, db:
            db.execute("DELETE FROM news_tracked WHERE user_id=?", (user_id,))
            db.executemany("INSERT INTO news_tracked VALUES (?,?)", [(user_id, item) for item in values])
        return values

    def create_token(self, user_id, name):
        name = clean_text(name, "Nom", 60)
        token = "fnk_" + secrets.token_urlsafe(32)
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT COUNT(*) FROM news_tokens WHERE user_id=?", (user_id,)).fetchone()[0] >= MAX_TOKENS:
                raise ValueError(f"Limite de {MAX_TOKENS} tokens atteinte.")
            cursor = db.execute("INSERT INTO news_tokens(user_id,name,token,token_hash,created_at) VALUES (?,?,?,?,?)",
                                (user_id, name, token, token_digest(token), int(time.time())))
        return {"id": cursor.lastrowid, "name": name, "token": token}

    def delete_token(self, user_id, token_id):
        with closing(self.connect()) as db, db:
            if not db.execute("DELETE FROM news_tokens WHERE id=? AND user_id=?", (token_id, user_id)).rowcount:
                raise ValueError("Token introuvable.")

    def prompt(self, user_id, token_id, identifiers, at, base_url, lang="fr"):
        lang = lang if lang in PROMPT_TEMPLATES else "fr"
        at = DEFAULT_TIME if at in (None, "") else at
        if not isinstance(at, str) or not TIME_PATTERN.fullmatch(at):
            raise ValueError("Heure d’exécution invalide (format HH:MM).")
        values = sorted({identifier_value(item) for item in identifiers or []})
        if not values:
            raise ValueError("Sélectionnez au moins un ISIN.")
        names = {item["identifier"]: item.get("name") for item in self.instruments(user_id, include_hidden=True)}
        with closing(self.connect()) as db:
            row = db.execute("SELECT name,token FROM news_tokens WHERE id=? AND user_id=?", (token_id, user_id)).fetchone()
        if not row:
            raise ValueError("Choisissez un token.")
        lines = "\n".join(f"- {identifier}" + (f" — {names[identifier]}" if names.get(identifier) else "") for identifier in values)
        replacements = {"FREQ": schedule_text(lang, at), "COUNT": str(len(values)), "COMPANIES": lines,
                        "URL": base_url.rstrip("/") + "/api/news/articles", "TOKEN": row["token"], "EXAMPLE": values[0],
                        "TITLE_LIMIT": str(MAX_TITLE), "CONTENT_LIMIT": f"{MAX_CONTENT:,}".replace(",", " "), "BATCH": str(MAX_BATCH)}
        text = PROMPT_TEMPLATES[lang]
        for key, value in replacements.items():
            text = text.replace("{{" + key + "}}", value)
        return text

    # ---- ingestion (bearer token) ----
    def authenticate(self, token):
        if not token:
            return None
        digest = token_digest(token)
        with closing(self.connect()) as db, db:
            row = db.execute("SELECT id,user_id,name,token_hash FROM news_tokens WHERE token_hash=?", (digest,)).fetchone()
            if not row or not hmac.compare_digest(row["token_hash"], digest):
                return None
            db.execute("UPDATE news_tokens SET last_used_at=? WHERE id=?", (int(time.time()), row["id"]))
        return {"user_id": row["user_id"], "source": row["name"]}

    def publish(self, auth, data):
        items = data.get("articles") if isinstance(data.get("articles"), list) else [data]
        if not 0 < len(items) <= MAX_BATCH:
            raise ValueError(f"Envoyez entre 1 et {MAX_BATCH} articles.")
        parsed = []
        for item in items:
            if not isinstance(item, dict):
                raise ValueError("Article invalide.")
            identifier = identifier_value(item.get("isin") or item.get("identifier"))
            title = clean_text(item.get("title"), "Titre", MAX_TITLE)
            content = clean_text(item.get("content"), "Contenu", MAX_CONTENT)
            score = item.get("score", 3)
            if isinstance(score, bool) or not isinstance(score, int) or not 1 <= score <= 5:
                raise ValueError("Score invalide : entier de 1 à 5.")
            sentiment = item.get("sentiment", "neutral")
            if sentiment not in SENTIMENTS:
                raise ValueError("Orientation invalide : bullish, neutral ou bearish.")
            parsed.append((identifier, title, content, score, sentiment))
        created = duplicates = 0
        now = int(time.time())
        with closing(self.connect()) as db, db:
            for identifier, title, content, score, sentiment in parsed:
                fingerprint = hashlib.sha256(f"{identifier}\n{title.lower()}".encode()).hexdigest()
                cursor = db.execute("INSERT OR IGNORE INTO news_articles(user_id,identifier,title,content,source,created_at,fingerprint,score,sentiment) VALUES (?,?,?,?,?,?,?,?,?)",
                                    (auth["user_id"], identifier, title, content, auth["source"], now, fingerprint, score, sentiment))
                created += cursor.rowcount
                duplicates += 1 - cursor.rowcount
        return {"created": created, "duplicates": duplicates}

    # ---- reading (session user) ----
    def articles(self, user_id, page, identifier=None):
        try:
            page = max(1, int(page))
        except (TypeError, ValueError):
            page = 1
        where, args = "user_id=?", [user_id]
        if identifier:
            where += " AND identifier=?"
            args.append(identifier_value(identifier))
        with closing(self.connect()) as db:
            total = db.execute(f"SELECT COUNT(*) FROM news_articles WHERE {where}", args).fetchone()[0]
            pages = max(1, -(-total // PAGE_SIZE))
            page = min(page, pages)
            rows = db.execute(f"SELECT id,identifier,title,content,source,created_at,score,sentiment FROM news_articles WHERE {where} "
                              "ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?", args + [PAGE_SIZE, (page - 1) * PAGE_SIZE])
            articles = [{"id": row["id"], "identifier": row["identifier"], "title": row["title"], "content": row["content"],
                         "source": row["source"], "createdAt": row["created_at"],
                         "score": row["score"], "sentiment": row["sentiment"]} for row in rows]
        return {"articles": articles, "page": page, "pages": pages, "total": total, "pageSize": PAGE_SIZE}

    def delete_article(self, user_id, article_id):
        with closing(self.connect()) as db, db:
            if not db.execute("DELETE FROM news_articles WHERE id=? AND user_id=?", (article_id, user_id)).rowcount:
                raise ValueError("Actualité introuvable.")

