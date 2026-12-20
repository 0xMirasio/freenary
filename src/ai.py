"""AI review: read-only API tokens with chosen scopes, the monthly scheduled-task prompt and the published reviews.

A token lets an AI read the portfolios and data the user ticked (GET /api/ai/portfolio) and publish its review
(POST /api/ai/reports). Nothing else: no account, no change, no database export. Tokens are excluded from the
profile backup (like news tokens); reviews are included.
"""
import hashlib
import hmac
import json
import re
import secrets
import time
from contextlib import closing
from pathlib import Path

PROMPT_TEMPLATES = {code: Path(__file__).with_name(name).read_text(encoding="utf-8")
                    for code, name in (("fr", "ai_prompt.md"), ("en", "ai_prompt_en.md"))}
MAX_TOKENS = 10
MAX_TITLE = 200
MAX_CONTENT = 100_000
PAGE_SIZE = 20
DEFAULT_TIME = "08:00"
TIME_PATTERN = re.compile(r"([01]\d|2[0-3]):[0-5]\d")

# What a token may read. Every option is ticked by default when a token is created.
DATA_SCOPES = {
    "valuation": ("Valorisation et positions", "Valuation and positions"),
    "history": ("Historique de valeur et performances", "Value history and performance"),
    "operations": ("Journal des opérations (prix d’achat et de vente)", "Operations journal (buy and sell prices)"),
    "deposits": ("Versements et liquidités par enveloppe", "Deposits and cash per envelope"),
    "gains": ("Plus-values latente, réalisée et totale", "Latent, realised and total gains"),
    "dividends": ("Dividendes à venir", "Upcoming dividends"),
    "news": ("Actualités collectées sur les titres", "News collected on the holdings"),
}

# Sections of the review the prompt can ask for (all ticked by default): (fr title, fr brief, en title, en brief)
ASPECTS = {
    "summary": ("Synthèse", "valorisation, versements, plus-value totale, latente et réalisée, variation du mois et depuis le début (corrigée des versements)",
                "Summary", "value, deposits, total, latent and realised gains, change over the month and since the start (corrected for deposits)"),
    "performance": ("Performance", "mois écoulé, YTD, 1 an et depuis le début, comparés à des indices de référence (MSCI World, S&P 500, CAC 40, Nasdaq-100) sur les mêmes périodes",
                    "Performance", "last month, YTD, 1 year and since the start, compared with benchmarks (MSCI World, S&P 500, CAC 40, Nasdaq-100) over the same periods"),
    "allocation": ("Allocation", "répartition par enveloppe, secteur, zone géographique et devise ; concentration (top 3 / top 5) et dépendance à un titre",
                   "Allocation", "split by envelope, sector, region and currency; concentration (top 3 / top 5) and dependence on one holding"),
    "positions": ("Analyse ligne par ligne", "pour chaque position : PRU face au cours, plus-value, poids, évolution du mois, thèse d’investissement et points de vigilance",
                  "Position by position", "for each holding: cost basis vs price, gain, weight, change over the month, investment thesis and points of attention"),
    "risk": ("Risque", "volatilité observée, plus forte baisse depuis le plus haut, exposition au change, aux thématiques dominantes et aux produits à effet de levier",
             "Risk", "observed volatility, largest drawdown from the high, currency exposure, exposure to dominant themes and leveraged products"),
    "operations": ("Opérations du mois", "achats et ventes du mois, leur timing au regard des cours depuis, plus-values réalisées",
                   "Operations of the month", "buys and sells of the month, their timing against prices since, realised gains"),
    "envelopes": ("Enveloppes et fiscalité", "PEA face au CTO, éligibilité PEA des titres, liquidités inactives, versements du mois",
                  "Envelopes and tax", "tax-advantaged vs ordinary accounts, eligibility of holdings, idle cash, deposits of the month"),
    "dividends": ("Dividendes et revenus", "dividendes perçus et à venir, rendement du portefeuille",
                  "Dividends and income", "dividends received and upcoming, portfolio yield"),
    "news": ("Actualité et perspectives", "événements récents et à venir pour chaque ligne (résultats, macroéconomie, taux, change), avec sources datées",
             "News and outlook", "recent and upcoming events for each holding (earnings, macro, rates, currencies), with dated sources"),
    "advice": ("Conseils", "rééquilibrage, renforcement ou allègement, idées cohérentes avec le portefeuille, chacune argumentée avec un niveau de conviction",
               "Advice", "rebalancing, adding or trimming, ideas consistent with the portfolio, each argued with a conviction level"),
    "forecast": ("Prévisions", "scénarios à 1, 3 et 6 mois (prudent, central, optimiste) avec leurs hypothèses, sans promesse de rendement",
                 "Forecasts", "1, 3 and 6-month scenarios (cautious, central, optimistic) with their assumptions, no promised return"),
    "virtual": ("Réel face au virtuel", "ce que les portefeuilles virtuels font de mieux ou de moins bien que le réel, et les idées à transposer",
                "Real vs virtual", "what the virtual portfolios do better or worse than the real one, and the ideas worth moving over"),
    "actions": ("Plan d’action", "3 à 5 actions concrètes pour le mois suivant et les points à surveiller",
                "Action plan", "3 to 5 concrete actions for the next month and what to watch"),
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS ai_tokens (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    token TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    scopes TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS ai_reports (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_reports_user_date ON ai_reports(user_id, created_at DESC, id DESC);
"""


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def clean_text(value, label, limit):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label} requis.")
    value = value.replace("\r\n", "\n").replace("\x00", "").strip()
    if len(value) > limit:
        raise ValueError(f"{label} trop long (maximum {limit} caractères).")
    return value


class AiService:
    def __init__(self, connect, books):
        self.connect = connect
        self.books = books  # books(user_id) -> the user's virtual portfolios

    def portfolios(self, user_id):
        """Portfolios a token can open: "real" and the virtual books ("v<key>")."""
        return [{"id": "real", "name": "Réel"}] + [{"id": f"v{book['key']}", "name": book["name"]} for book in self.books(user_id)]

    # ---- configuration (session user) ----
    def config(self, user_id, lang="fr"):
        en = lang == "en"
        with closing(self.connect()) as db:
            tokens = []
            for row in db.execute("SELECT * FROM ai_tokens WHERE user_id=? ORDER BY id", (user_id,)):
                scopes = json.loads(row["scopes"])
                tokens.append({"id": row["id"], "name": row["name"], "preview": row["token"][:8] + "…" + row["token"][-4:],
                               "createdAt": row["created_at"], "lastUsedAt": row["last_used_at"], "scopes": scopes})
        return {"tokens": tokens, "portfolios": self.portfolios(user_id), "defaultTime": DEFAULT_TIME,
                "data": [{"id": key, "label": labels[1 if en else 0]} for key, labels in DATA_SCOPES.items()],
                "aspects": [{"id": key, "label": a[2 if en else 0], "brief": a[3 if en else 1]} for key, a in ASPECTS.items()]}

    def _scopes(self, user_id, data):
        if not isinstance(data, dict):
            raise ValueError("Accès du token invalide.")
        known = {item["id"] for item in self.portfolios(user_id)}
        portfolios = data.get("portfolios")
        scopes = data.get("data")
        if not isinstance(portfolios, list) or not portfolios or not set(portfolios) <= known:
            raise ValueError("Choisissez au moins un portefeuille.")
        if not isinstance(scopes, list) or not scopes or not set(scopes) <= set(DATA_SCOPES):
            raise ValueError("Choisissez au moins une donnée accessible.")
        return {"portfolios": sorted(set(portfolios), key=lambda item: (item != "real", item)), "data": [key for key in DATA_SCOPES if key in scopes]}

    def create_token(self, user_id, name, scopes):
        name = clean_text(name, "Nom", 60)
        scopes = self._scopes(user_id, scopes)
        token = "fai_" + secrets.token_urlsafe(32)
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT COUNT(*) FROM ai_tokens WHERE user_id=?", (user_id,)).fetchone()[0] >= MAX_TOKENS:
                raise ValueError(f"Limite de {MAX_TOKENS} tokens atteinte.")
            cursor = db.execute("INSERT INTO ai_tokens(user_id,name,token,token_hash,scopes,created_at) VALUES (?,?,?,?,?,?)",
                                (user_id, name, token, digest(token), json.dumps(scopes), int(time.time())))
        return {"id": cursor.lastrowid, "name": name, "token": token, "scopes": scopes}

    def delete_token(self, user_id, token_id):
        with closing(self.connect()) as db, db:
            if not db.execute("DELETE FROM ai_tokens WHERE id=? AND user_id=?", (token_id, user_id)).rowcount:
                raise ValueError("Token introuvable.")

    def prompt(self, user_id, token_id, day, at, aspects, base_url, lang="fr"):
        lang = lang if lang in PROMPT_TEMPLATES else "fr"
        en = lang == "en"
        at = DEFAULT_TIME if at in (None, "") else at
        if not isinstance(at, str) or not TIME_PATTERN.fullmatch(at):
            raise ValueError("Heure d’exécution invalide (format HH:MM).")
        if isinstance(day, bool) or not isinstance(day, int) or not 1 <= day <= 28:
            raise ValueError("Jour du mois invalide (1 à 28).")
        if not isinstance(aspects, list) or not aspects or not set(aspects) <= set(ASPECTS):
            raise ValueError("Choisissez au moins un aspect du bilan.")
        with closing(self.connect()) as db:
            row = db.execute("SELECT name,token,scopes FROM ai_tokens WHERE id=? AND user_id=?", (token_id, user_id)).fetchone()
        if not row:
            raise ValueError("Choisissez un token.")
        scopes = json.loads(row["scopes"])
        names = {item["id"]: item["name"] for item in self.portfolios(user_id)}
        chosen = [key for key in ASPECTS if key in aspects]
        sections = "\n".join(f"{index}. **{ASPECTS[key][2 if en else 0]}** — {ASPECTS[key][3 if en else 1]}"
                             for index, key in enumerate(chosen, 1))
        headings = "\n".join(f"    - `## {ASPECTS[key][2 if en else 0]}`" for key in chosen)
        root = base_url.rstrip("/")
        replacements = {
            "FREQ": (f"once a month, on day {day} at {at} (Paris time)" if en else f"une fois par mois, le {'1er' if day == 1 else day} à {at.replace(':', 'h')} (heure de Paris)"),
            "DATA_URL": root + "/api/ai/portfolio", "REPORT_URL": root + "/api/ai/reports", "TOKEN": row["token"],
            "PORTFOLIOS": "\n".join(f"- `{item}` — {names.get(item, item)}" for item in scopes["portfolios"]),
            "DATA": "\n".join(f"- `{key}` — {DATA_SCOPES[key][1 if en else 0]}" for key in scopes["data"]),
            "SECTIONS": sections, "HEADINGS": headings, "CONTENT_LIMIT": f"{MAX_CONTENT:,}".replace(",", " "),
            "TITLE_LIMIT": str(MAX_TITLE),
        }
        text = PROMPT_TEMPLATES[lang]
        for key, value in replacements.items():
            text = text.replace("{{" + key + "}}", value)
        return text

    # ---- bearer token ----
    def authenticate(self, token):
        if not token or not token.startswith("fai_"):
            return None
        hashed = digest(token)
        with closing(self.connect()) as db, db:
            row = db.execute("SELECT id,user_id,name,token_hash,scopes FROM ai_tokens WHERE token_hash=?", (hashed,)).fetchone()
            if not row or not hmac.compare_digest(row["token_hash"], hashed):
                return None
            db.execute("UPDATE ai_tokens SET last_used_at=? WHERE id=?", (int(time.time()), row["id"]))
        scopes = json.loads(row["scopes"])
        # A virtual portfolio deleted since the token was created is no longer readable.
        known = {item["id"] for item in self.portfolios(row["user_id"])}
        scopes["portfolios"] = [item for item in scopes["portfolios"] if item in known]
        return {"user_id": row["user_id"], "source": row["name"], "scopes": scopes}

    def publish(self, auth, data):
        if not isinstance(data, dict):
            raise ValueError("Bilan invalide.")
        title = clean_text(data.get("title"), "Titre", MAX_TITLE)
        content = clean_text(data.get("content"), "Contenu", MAX_CONTENT)
        with closing(self.connect()) as db, db:
            cursor = db.execute("INSERT INTO ai_reports(user_id,title,content,source,created_at) VALUES (?,?,?,?,?)",
                                (auth["user_id"], title, content, auth["source"], int(time.time())))
        return {"id": cursor.lastrowid}

    # ---- reading (session user) ----
    def reports(self, user_id, page):
        try:
            page = max(1, int(page))
        except (TypeError, ValueError):
            page = 1
        with closing(self.connect()) as db:
            total = db.execute("SELECT COUNT(*) FROM ai_reports WHERE user_id=?", (user_id,)).fetchone()[0]
            pages = max(1, -(-total // PAGE_SIZE))
            page = min(page, pages)
            rows = db.execute("SELECT * FROM ai_reports WHERE user_id=? ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",
                              (user_id, PAGE_SIZE, (page - 1) * PAGE_SIZE)).fetchall()
        return {"reports": [{"id": r["id"], "title": r["title"], "content": r["content"], "source": r["source"],
                             "createdAt": r["created_at"]} for r in rows], "page": page, "pages": pages, "total": total}

    def delete_report(self, user_id, report_id):
        with closing(self.connect()) as db, db:
            if not db.execute("DELETE FROM ai_reports WHERE id=? AND user_id=?", (report_id, user_id)).rowcount:
                raise ValueError("Bilan introuvable.")


def time_weighted(points, deposits):
    """Deposit-corrected performance index of a value history: same method as the site's charts."""
    flows = sorted((d["time"], d["amount"]) for d in deposits or [] if d.get("amount"))
    if not points:
        return []
    index, result, j = 100.0, [], 0
    while j < len(flows) and flows[j][0] <= points[0]["time"]:
        j += 1
    result.append((points[0]["time"], index))
    for previous, point in zip(points, points[1:]):
        flow = 0.0
        while j < len(flows) and flows[j][0] <= point["time"]:
            flow += flows[j][1]
            j += 1
        step = (point["value"] - flow) / previous["value"] if previous["value"] > 0 else 1.0
        index *= step if step > 0 else 1.0
        result.append((point["time"], index))
    return result
