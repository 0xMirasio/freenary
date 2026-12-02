"""News feed: per-user API tokens, tracked ISINs, article storage and the scheduled-task prompt."""
import hashlib
import hmac
import secrets
import time
from contextlib import closing

from paper import identifier_value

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
    UNIQUE (user_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS news_articles_user_date ON news_articles(user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS news_articles_instrument ON news_articles(user_id, identifier, created_at DESC);
"""

INTERVALS = {"15": "15 minutes", "30": "30 minutes", "60": "heure", "180": "3 heures", "1440": "jour"}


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
        known = {item["identifier"]: item for item in self.instruments(user_id)}
        for identifier in tracked:
            known.setdefault(identifier, {"identifier": identifier, "name": None, "sources": ["Ajouté"]})
        instruments = [{"identifier": item["identifier"], "name": item.get("name"), "sources": item.get("sources", []),
                        "tracked": item["identifier"] in tracked, "articles": counts.get(item["identifier"], 0)}
                       for item in sorted(known.values(), key=lambda item: item["identifier"])]
        return {"tokens": tokens, "instruments": instruments, "intervals": INTERVALS}

    def set_tracked(self, user_id, identifiers):
        if not isinstance(identifiers, list):
            raise ValueError("Liste d’instruments invalide.")
        values = sorted({identifier_value(item) for item in identifiers})
        if len(values) > MAX_TRACKED:
            raise ValueError(f"Limite de {MAX_TRACKED} instruments suivis.")
        if "LIQUIDITY_EURO" in values:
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

    def prompt(self, user_id, token_id, identifiers, interval, base_url):
        if interval not in INTERVALS:
            raise ValueError("Fréquence invalide.")
        values = sorted({identifier_value(item) for item in identifiers or []})
        if not values:
            raise ValueError("Sélectionnez au moins un ISIN.")
        names = {item["identifier"]: item.get("name") for item in self.instruments(user_id, include_hidden=True)}
        with closing(self.connect()) as db:
            row = db.execute("SELECT name,token FROM news_tokens WHERE id=? AND user_id=?", (token_id, user_id)).fetchone()
        if not row:
            raise ValueError("Choisissez un token.")
        lines = "\n".join(f"- {identifier}" + (f" ({names[identifier]})" if names.get(identifier) else "") for identifier in values)
        return PROMPT.format(interval=INTERVALS[interval], lines=lines, url=base_url.rstrip("/") + "/api/news/articles",
                             token=row["token"], example=values[0], limit=MAX_CONTENT, title_limit=MAX_TITLE)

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
            parsed.append((identifier, title, content))
        created = duplicates = 0
        now = int(time.time())
        with closing(self.connect()) as db, db:
            for identifier, title, content in parsed:
                fingerprint = hashlib.sha256(f"{identifier}\n{title.lower()}".encode()).hexdigest()
                cursor = db.execute("INSERT OR IGNORE INTO news_articles(user_id,identifier,title,content,source,created_at,fingerprint) VALUES (?,?,?,?,?,?,?)",
                                    (auth["user_id"], identifier, title, content, auth["source"], now, fingerprint))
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
            rows = db.execute(f"SELECT id,identifier,title,content,source,created_at FROM news_articles WHERE {where} "
                              "ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?", args + [PAGE_SIZE, (page - 1) * PAGE_SIZE])
            articles = [{"id": row["id"], "identifier": row["identifier"], "title": row["title"], "content": row["content"],
                         "source": row["source"], "createdAt": row["created_at"]} for row in rows]
        return {"articles": articles, "page": page, "pages": pages, "total": total, "pageSize": PAGE_SIZE}

    def delete_article(self, user_id, article_id):
        with closing(self.connect()) as db, db:
            if not db.execute("DELETE FROM news_articles WHERE id=? AND user_id=?", (article_id, user_id)).rowcount:
                raise ValueError("Actualité introuvable.")


PROMPT = """Tu es un veilleur d’actualités financières. À chaque exécution (fréquence : toutes les {interval}), recherche sur le web les actualités les plus récentes et réellement nouvelles concernant les valeurs suivantes (ISIN) :

{lines}

## Règles de recherche
- Utilise des sources fiables et datées (communiqués officiels, presse financière, résultats, dividendes, opérations de capital, changements de recommandation, événements réglementaires).
- Ne retiens que les informations publiées depuis ta dernière exécution. S’il n’y a rien de nouveau pour une valeur, n’envoie rien pour elle.
- Ne retiens que les actualités MAJEURES et utiles à un investisseur : résultats financiers, relèvement ou abaissement de prévisions, dividendes, opérations de capital, fusions-acquisitions, changement de direction, décisions réglementaires ou judiciaires, mouvements de cours significatifs avec leur cause, changement de recommandation d’un acteur important.
- N’envoie RIEN si l’actualité est mineure, anecdotique, redondante, purement promotionnelle ou sans impact probable sur la valeur (simple commentaire de marché, article de blog, répétition d’une information déjà envoyée). En cas de doute sur l’importance, ne l’envoie pas.
- Il est normal et attendu qu’une exécution n’envoie aucun article : dans ce cas, n’effectue aucune requête et termine sans rien publier.
- Pas de rumeurs non sourcées, pas de conseils d’investissement, pas d’invention : reste factuel.
- Rédige en français.

## Format de chaque actualité
- `isin` : l’ISIN de la liste ci-dessus concerné par l’actualité (exactement tel qu’indiqué).
- `title` : titre court et explicite ({title_limit} caractères maximum).
- `content` : descriptif de l’actualité en texte uniquement au format Markdown (paragraphes, listes à puces, **gras** autorisés ; ni image, ni HTML, ni lien obligatoire ; {limit} caractères maximum). Termine par la source et la date de publication.

## Procédure d’envoi
Pour chaque actualité (ou en lot via `articles`, 20 maximum par requête), envoie une requête HTTP POST :

```
curl -sS -X POST "{url}" \\
  -H "Authorization: Bearer {token}" \\
  -H "Content-Type: application/json" \\
  -d '{{"isin":"{example}","title":"Titre de l’actualité","content":"Descriptif en **Markdown**.\\n\\n- point clé\\n\\nSource : Nom du média, 02/12/2026"}}'
```

Envoi en lot : `{{"articles":[{{"isin":"...","title":"...","content":"..."}}]}}`.

Réponse attendue : `{{"created":1,"duplicates":0}}`. Un doublon (même ISIN et même titre) est ignoré sans erreur. En cas d’erreur HTTP 400, corrige le contenu et renvoie ; en cas de 401, arrête-toi et signale que le token est invalide.
N’envoie jamais ce token ailleurs que vers l’URL ci-dessus.
"""
