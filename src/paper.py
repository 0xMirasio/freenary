"""Persistent paper portfolios. All money and execution prices are in EUR."""
import contextlib
import math
import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from variations import market_variations, holding_opened_at
import envelopes

CASH_CURRENCIES = {"LIQUIDITY_EURO": "EUR", "LIQUIDITY_USD": "USD"}
CASH_IDS = {currency: identifier for identifier, currency in CASH_CURRENCIES.items()}
DEFAULT_USD_RATE = 0.86

PAPER_SCHEMA = """
CREATE TABLE IF NOT EXISTS paper_accounts (
 user_id INTEGER PRIMARY KEY REFERENCES users(id), initial_cash REAL NOT NULL,
 cash REAL NOT NULL, created_at INTEGER NOT NULL,
 cash_usd REAL NOT NULL DEFAULT 0, usd_rate REAL NOT NULL DEFAULT 0.86);
CREATE TABLE IF NOT EXISTS paper_positions (
 user_id INTEGER NOT NULL REFERENCES users(id), identifier TEXT NOT NULL,
 name TEXT NOT NULL, shares REAL NOT NULL, cost REAL NOT NULL,
 price REAL NOT NULL, quoted_at INTEGER NOT NULL DEFAULT 0,
 group_name TEXT NOT NULL DEFAULT 'Virtuel',
 sector TEXT NOT NULL DEFAULT '',
 PRIMARY KEY(user_id,identifier,group_name));
CREATE TABLE IF NOT EXISTS paper_trades (
 id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
 identifier TEXT NOT NULL, side TEXT NOT NULL, shares REAL NOT NULL,
 price REAL NOT NULL, recorded_at INTEGER NOT NULL,
 group_name TEXT NOT NULL DEFAULT 'Virtuel');
CREATE TABLE IF NOT EXISTS paper_snapshots (
 user_id INTEGER NOT NULL REFERENCES users(id), recorded_at INTEGER NOT NULL,
 value REAL NOT NULL, PRIMARY KEY(user_id,recorded_at));
CREATE TABLE IF NOT EXISTS paper_imports (
 user_id INTEGER PRIMARY KEY REFERENCES users(id), csv_text TEXT NOT NULL,
 filename TEXT NOT NULL, imported_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS paper_quotes (
 user_id INTEGER NOT NULL REFERENCES users(id), identifier TEXT NOT NULL,
 currency TEXT NOT NULL, price REAL NOT NULL, fx_rate REAL NOT NULL,
 symbol TEXT NOT NULL, PRIMARY KEY(user_id,identifier));
CREATE TABLE IF NOT EXISTS paper_asset_snapshots (
 user_id INTEGER NOT NULL REFERENCES users(id), identifier TEXT NOT NULL,
 group_name TEXT NOT NULL, recorded_at INTEGER NOT NULL, value REAL NOT NULL,
 PRIMARY KEY(user_id,identifier,group_name,recorded_at));
CREATE TABLE IF NOT EXISTS paper_market_history (
 user_id INTEGER NOT NULL REFERENCES users(id), identifier TEXT NOT NULL,
 history_json TEXT NOT NULL, PRIMARY KEY(user_id,identifier));
CREATE TABLE IF NOT EXISTS paper_books (
 key INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
 name TEXT NOT NULL, created_at INTEGER NOT NULL);
"""
# Every paper_* table stores a book key in its user_id column. A user's first book keeps the
# user's own id as key (existing data stays in place); further books use negative keys, which
# can never collide with a user id.
DEFAULT_BOOK_NAME = 'Virtuel 1'


def book_name(value):
    name = re.sub(r'\s+', ' ', str(value or '')).strip()
    if not name:
        raise ValueError('Indiquez un nom de portefeuille.')
    if len(name) > 60:
        raise ValueError('Nom de portefeuille : 60 caractères maximum.')
    return name


def positive_number(value, label, maximum=1e12, allow_zero=False):
    try:
        result = float(str(value).replace(',', '.'))
    except (TypeError, ValueError):
        raise ValueError(f'{label} invalide.')
    if not math.isfinite(result) or result < 0 or (result == 0 and not allow_zero) or result > maximum:
        raise ValueError(f'{label} doit être positif et inférieur ou égal à {maximum:g}.')
    return result


def migrate_paper(db):
    """Preserve existing paper holdings while enabling one symbol per envelope."""
    account_columns = {r['name'] for r in db.execute('PRAGMA table_info(paper_accounts)')}
    if 'cash_usd' not in account_columns:
        db.execute('ALTER TABLE paper_accounts ADD COLUMN cash_usd REAL NOT NULL DEFAULT 0')
    if 'usd_rate' not in account_columns:
        db.execute(f'ALTER TABLE paper_accounts ADD COLUMN usd_rate REAL NOT NULL DEFAULT {DEFAULT_USD_RATE}')
    if 'group_name' not in {r['name'] for r in db.execute('PRAGMA table_info(paper_positions)')}:
        db.execute('BEGIN IMMEDIATE')
        db.execute("CREATE TABLE paper_positions_v2 (user_id INTEGER NOT NULL REFERENCES users(id), identifier TEXT NOT NULL, name TEXT NOT NULL, shares REAL NOT NULL, cost REAL NOT NULL, price REAL NOT NULL, quoted_at INTEGER NOT NULL DEFAULT 0, group_name TEXT NOT NULL DEFAULT 'Virtuel', PRIMARY KEY(user_id,identifier,group_name))")
        db.execute("INSERT INTO paper_positions_v2 SELECT *, 'Virtuel' FROM paper_positions")
        db.execute('DROP TABLE paper_positions')
        db.execute('ALTER TABLE paper_positions_v2 RENAME TO paper_positions')
    if 'sector' not in {r['name'] for r in db.execute('PRAGMA table_info(paper_positions)')}:
        db.execute("ALTER TABLE paper_positions ADD COLUMN sector TEXT NOT NULL DEFAULT ''")
    if 'group_name' not in {r['name'] for r in db.execute('PRAGMA table_info(paper_trades)')}:
        db.execute("ALTER TABLE paper_trades ADD COLUMN group_name TEXT NOT NULL DEFAULT 'Virtuel'")
    columns = {r['name'] for r in db.execute('PRAGMA table_info(paper_trades)')}
    for name, definition in [('currency', "TEXT NOT NULL DEFAULT 'EUR'"), ('original_price', 'REAL'), ('fx_rate', 'REAL NOT NULL DEFAULT 1')]:
        if name not in columns:
            db.execute(f'ALTER TABLE paper_trades ADD COLUMN {name} {definition}')
    db.execute('UPDATE paper_trades SET original_price=price WHERE original_price IS NULL')
    db.execute('INSERT OR IGNORE INTO paper_books(key,user_id,name,created_at) SELECT user_id,user_id,?,created_at FROM paper_accounts WHERE user_id>0',
               (DEFAULT_BOOK_NAME,))


def sector_value(value):
    return re.sub(r'\s+', ' ', str(value or '')).strip()[:80]


def identifier_value(value):
    result = str(value or '').strip().upper()
    if not re.fullmatch(r'[A-Z0-9.^=\-]{1,40}', result):
        raise ValueError('Indiquez un ticker ou un ISIN valide.')
    return result


def native_pru_from_journal(trades, position, currency):
    """Use original acquisition prices only when the journal matches this holding."""
    shares = cost = native_cost = 0.0
    exact = True
    for trade in trades:
        quantity, price = trade['shares'], trade['price']
        original = trade['original_price'] if trade['original_price'] is not None else price
        known = currency == 'EUR' or trade['currency'] == currency
        unit = price if currency == 'EUR' else original
        if trade['side'] == 'edit':
            shares, cost, native_cost, exact = quantity, quantity*price, quantity*unit, known
        elif trade['side'] == 'buy':
            if shares <= 1e-12:
                shares = cost = native_cost = 0.0
                exact = True
            shares += quantity
            cost += quantity*price
            native_cost += quantity*unit
            exact = exact and known
        elif trade['side'] == 'sell':
            if shares <= 0 or quantity > shares+1e-8:
                exact = False
                shares = 0
                continue
            fraction = max(0,(shares-quantity)/shares)
            cost *= fraction
            native_cost *= fraction
            shares = max(0,shares-quantity)
    if exact and shares > 0 and math.isclose(shares,position['shares'],rel_tol=1e-9,abs_tol=1e-8) and math.isclose(cost,position['cost'],rel_tol=1e-9,abs_tol=1e-8):
        return native_cost/shares
    return None


class PaperService:
    def __init__(self, connect, quote, usd_rate=None):
        self.connect, self.quote, self.usd_rate = connect, quote, usd_rate
        self.locks = {}
        self.guard = threading.Lock()

    def lock(self, user_id):
        with self.guard:
            return self.locks.setdefault(user_id, threading.RLock())

    def snapshot(self, db, user_id):
        account = db.execute('SELECT cash,cash_usd,usd_rate FROM paper_accounts WHERE user_id=?', (user_id,)).fetchone()
        cash = account['cash'] + account['cash_usd']*account['usd_rate']
        value = cash + db.execute('SELECT COALESCE(SUM(shares*price),0) FROM paper_positions WHERE user_id=?', (user_id,)).fetchone()[0]
        last = db.execute('SELECT MAX(recorded_at) FROM paper_snapshots WHERE user_id=?', (user_id,)).fetchone()[0] or 0
        timestamp = max(int(time.time()*1000), last+1)
        db.execute('INSERT INTO paper_snapshots VALUES(?,?,?)', (user_id,timestamp,value))
        db.execute('INSERT INTO paper_asset_snapshots SELECT user_id,identifier,group_name,?,shares*price FROM paper_positions WHERE user_id=?',(timestamp,user_id))
        # Each envelope's cash too, so an envelope's history is its full value (positions + liquidity).
        db.execute("INSERT OR REPLACE INTO paper_asset_snapshots SELECT user_id,'LIQUIDITY_EURO',name,?,cash+cash_usd*? FROM paper_envelopes WHERE user_id=?",
                   (timestamp,account['usd_rate'],user_id))

    def create(self, user_id, initial_cash):
        initial_cash = positive_number(initial_cash, 'Capital initial')
        with self.lock(user_id), self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            if db.execute('SELECT 1 FROM paper_accounts WHERE user_id=?', (user_id,)).fetchone():
                raise ValueError('Votre portefeuille virtuel existe déjà.')
            now = int(time.time()*1000)
            db.execute('INSERT INTO paper_accounts(user_id,initial_cash,cash,created_at) VALUES(?,?,?,?)', (user_id,initial_cash,initial_cash,now))
            if user_id > 0:
                db.execute('INSERT OR IGNORE INTO paper_books(key,user_id,name,created_at) VALUES(?,?,?,?)', (user_id,user_id,DEFAULT_BOOK_NAME,now))
            self._open_with_deposit(db, user_id, initial_cash, now)
            self.snapshot(db,user_id)

    # ---------- several virtual portfolios per user ----------
    def books(self, user_id):
        """The user's virtual portfolios, oldest first, valued at their last known prices (no network)."""
        with self.connect() as db:
            db.execute('INSERT OR IGNORE INTO paper_books(key,user_id,name,created_at) SELECT user_id,user_id,?,created_at FROM paper_accounts WHERE user_id=?',
                       (DEFAULT_BOOK_NAME,user_id))
            rows = db.execute('''SELECT b.key,b.name,b.created_at,a.initial_cash,a.cash,a.cash_usd,a.usd_rate,
                    (SELECT COALESCE(SUM(shares*price),0) FROM paper_positions p WHERE p.user_id=b.key) AS invested,
                    (SELECT COUNT(*) FROM paper_positions p WHERE p.user_id=b.key) AS lines,
                    (SELECT COUNT(*) FROM paper_trades t WHERE t.user_id=b.key) AS operations
                    FROM paper_books b LEFT JOIN paper_accounts a ON a.user_id=b.key
                    WHERE b.user_id=? ORDER BY b.created_at,b.key''', (user_id,)).fetchall()
        result = []
        for r in rows:
            cash = (r['cash'] or 0) + (r['cash_usd'] or 0)*(r['usd_rate'] or 0)
            value = cash + r['invested']
            initial = r['initial_cash'] or 0
            result.append({'key':r['key'],'name':r['name'],'createdAt':r['created_at'],'initialCash':initial,
                           'cash':cash,'invested':r['invested'],'value':value,'gain':value-initial,
                           'gainPercent':(value/initial-1)*100 if initial else None,
                           'lines':r['lines'],'operations':r['operations']})
        return result

    def resolve(self, user_id, requested=None):
        """Book key to use for this user: the requested one if it belongs to them, else their first."""
        books = self.books(user_id)
        if requested in (None, ''):
            return books[0]['key'] if books else user_id
        try:
            key = int(requested)
        except (TypeError, ValueError):
            raise ValueError('Portefeuille virtuel introuvable.')
        if not any(book['key'] == key for book in books):
            raise ValueError('Portefeuille virtuel introuvable.')
        return key

    @staticmethod
    def _unique_name(db, user_id, name, key=None):
        if db.execute('SELECT 1 FROM paper_books WHERE user_id=? AND lower(name)=lower(?) AND key IS NOT ?', (user_id,name,key)).fetchone():
            raise ValueError(f'Un portefeuille virtuel s’appelle déjà « {name} ».')

    def create_book(self, user_id, name, initial_cash):
        name = book_name(name)
        initial_cash = positive_number(initial_cash, 'Capital initial')
        with self.lock(user_id), self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            self._unique_name(db, user_id, name)
            own_free = not db.execute('SELECT 1 FROM paper_books WHERE key=?', (user_id,)).fetchone() and \
                not db.execute('SELECT 1 FROM paper_accounts WHERE user_id=?', (user_id,)).fetchone()
            key = user_id if own_free else min(db.execute('SELECT MIN(key) FROM paper_books').fetchone()[0] or 0, 0) - 1
            now = int(time.time()*1000)
            db.execute('INSERT INTO paper_books(key,user_id,name,created_at) VALUES(?,?,?,?)', (key,user_id,name,now))
            db.execute('INSERT INTO paper_accounts(user_id,initial_cash,cash,created_at) VALUES(?,?,?,?)', (key,initial_cash,initial_cash,now))
            self._open_with_deposit(db, key, initial_cash, now)
            self.snapshot(db,key)
        return key

    @staticmethod
    def _open_with_deposit(db, key, amount, now):
        """A new portfolio starts with its "Virtuel" envelope and its initial capital as first deposit."""
        envelopes.ensure(db, 'virtual', key, envelopes.DEFAULT_VIRTUAL)
        group = envelopes.require(db, 'virtual', key, envelopes.DEFAULT_VIRTUAL)
        envelopes.record_deposit(db, 'virtual', key, group, amount, now)
        envelopes.set_virtual_cash(db, key, group, 'EUR', amount)

    # ---------- envelopes and deposits of a virtual portfolio ----------
    def deposit(self, key, data):
        amount = positive_number(data.get('amount'), 'Montant du versement')
        with self.lock(key), self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            if not db.execute('SELECT 1 FROM paper_accounts WHERE user_id=?', (key,)).fetchone():
                raise ValueError('Créez d’abord votre portefeuille virtuel.')
            group = envelopes.require(db, 'virtual', key, data.get('group'))
            envelopes.add_virtual_cash(db, key, group, eur=amount)
            envelopes.record_deposit(db, 'virtual', key, group, amount)
            self.snapshot(db, key)

    def envelope(self, key, data):
        action = data.get('action')
        with self.lock(key), self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            if not db.execute('SELECT 1 FROM paper_accounts WHERE user_id=?', (key,)).fetchone():
                raise ValueError('Créez d’abord un portefeuille virtuel dans Gestion.')
            if action == 'create':
                return envelopes.create(db, 'virtual', key, data.get('name'))
            name = envelopes.require(db, 'virtual', key, data.get('name'))
            if action == 'rename':
                new = envelopes.envelope_name(data.get('newName'))
                if new != name and any(other.casefold() == new.casefold() and other != name for other in envelopes.names(db, 'virtual', key)):
                    raise ValueError(f'L’enveloppe « {new} » existe déjà.')
                envelopes.rename_rows(db, 'virtual', key, name, new)
                return new
            if action == 'delete':
                if db.execute('SELECT 1 FROM paper_positions WHERE user_id=? AND group_name=?', (key, name)).fetchone():
                    raise ValueError(f'L’enveloppe « {name} » contient encore des positions : vendez-les ou déplacez-les d’abord.')
                if any(value > 1e-9 for value in envelopes.virtual_cash(db, key, name)):
                    raise ValueError(f'L’enveloppe « {name} » contient encore des liquidités : mettez-les à 0 d’abord.')
                db.execute('DELETE FROM paper_envelopes WHERE user_id=? AND name=?', (key, name))
                return None
            raise ValueError('Action d’enveloppe inconnue.')

    def delete_position(self, key, data):
        """Remove a virtual line entered by mistake, with its operations and history; its purchases are refunded."""
        identifier = identifier_value(data.get('identifier'))
        group = str(data.get('group') or envelopes.DEFAULT_VIRTUAL)[:200]
        where = 'user_id=? AND identifier=? AND group_name=?'
        item = (key, identifier, group)
        with self.lock(key), self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            if not db.execute(f'SELECT 1 FROM paper_positions WHERE {where}', item).fetchone():
                raise ValueError('Cette position n’existe plus.')
            if db.execute(f"SELECT 1 FROM paper_trades WHERE {where} AND side='sell'", item).fetchone():
                raise ValueError('Cette ligne a des ventes : utilisez « Supprimer / vendre » pour la clôturer.')
            buys = db.execute(f"SELECT recorded_at,shares*price FROM paper_trades WHERE {where} AND side='buy'", item).fetchall()
            refund = sum(amount for _, amount in buys)
            if refund > 0:
                envelopes.add_virtual_cash(db, key, group, eur=refund)
            for when, value in db.execute(f'SELECT recorded_at,value FROM paper_asset_snapshots WHERE {where}', item).fetchall():
                back = sum(amount for bought, amount in buys if bought <= when)
                db.execute('UPDATE paper_snapshots SET value=value+? WHERE user_id=? AND recorded_at=?', (back - value, key, when))
                if back:
                    db.execute("INSERT INTO paper_asset_snapshots VALUES(?,'LIQUIDITY_EURO',?,?,?) ON CONFLICT(user_id,identifier,group_name,recorded_at) DO UPDATE SET value=value+excluded.value",
                               (key, group, when, back))
            for table in ('paper_asset_snapshots', 'paper_trades', 'paper_positions'):
                db.execute(f'DELETE FROM {table} WHERE {where}', item)
            self.snapshot(db, key)

    def rename_book(self, user_id, key, name):
        key, name = self.resolve(user_id, key), book_name(name)
        with self.lock(user_id), self.connect() as db:
            self._unique_name(db, user_id, name, key)
            db.execute('UPDATE paper_books SET name=? WHERE key=? AND user_id=?', (name,key,user_id))

    def delete_book(self, user_id, key):
        key = self.resolve(user_id, key)
        with self.lock(key), self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'paper\\_%' ESCAPE '\\' AND name<>'paper_books'")]
            for table in tables:
                db.execute(f'DELETE FROM "{table}" WHERE user_id=?', (key,))
            db.execute('DELETE FROM paper_books WHERE key=? AND user_id=?', (key,user_id))

    def trade(self, user_id, data):
        identifier = identifier_value(data.get('identifier'))
        side = data.get('side')
        if side not in ('buy','sell'):
            raise ValueError('Choisissez un achat ou une vente.')
        shares = positive_number(data.get('shares'), 'Quantité', 1e9)
        currency = data.get('currency', 'EUR')
        if currency not in ('EUR', 'USD'):
            raise ValueError('Choisissez EUR ou USD.')
        original_price = positive_number(data.get('price'), 'Prix unitaire', 1e9, allow_zero=side=='sell')
        rate = positive_number(data.get('fxRate'), 'Taux USD vers EUR', 1e6) if currency == 'USD' else 1.0
        price = original_price*rate
        with self.lock(user_id), self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            account = db.execute('SELECT * FROM paper_accounts WHERE user_id=?', (user_id,)).fetchone()
            if not account:
                raise ValueError('Créez d’abord votre portefeuille virtuel.')
            # A sale may target a position whose envelope predates envelope management.
            group = envelopes.require(db, 'virtual', user_id, data.get('group') or envelopes.DEFAULT_VIRTUAL) if side == 'buy' else str(data.get('group') or envelopes.DEFAULT_VIRTUAL)[:200]
            position = db.execute('SELECT * FROM paper_positions WHERE user_id=? AND identifier=? AND group_name=?', (user_id,identifier,group)).fetchone()
            cash, cash_usd = envelopes.virtual_cash(db, user_id, group)  # the envelope's own liquidity
            quantity, cost = (position['shares'], position['cost']) if position else (0,0)
            if side == 'sell' and data.get('sellAll') is True:
                shares = quantity
            amount = shares*price
            if amount > 1e12:
                raise ValueError('Montant simulé trop élevé.')
            if side == 'buy':
                # A dollar purchase spends dollar liquidity first; the rest comes from euros at the trade rate.
                from_usd = min(cash_usd, shares*original_price) if currency == 'USD' else 0.0
                from_eur = amount - from_usd*rate
                if from_eur > cash + 1e-8:
                    raise ValueError(f'Liquidités insuffisantes dans « {group} » ({cash:.2f} € disponibles pour {from_eur:.2f} €). Faites d’abord un versement.')
                quantity, cost = quantity+shares, cost+amount
                cash_change = (-from_eur, -from_usd)
            else:
                if not position or shares > quantity:
                    raise ValueError('Quantité supérieure à votre position virtuelle.')
                cost = cost*(quantity-shares)/quantity
                quantity = quantity-shares
                cash_change = (0.0, shares*original_price) if currency == 'USD' else (amount, 0.0)
            if quantity <= 1e-12:
                # The position goes; its past values stay in the envelope's history.
                db.execute('DELETE FROM paper_positions WHERE user_id=? AND identifier=? AND group_name=?', (user_id,identifier,group))
            else:
                name = position['name'] if position else str(data.get('name') or identifier)[:120]
                sector = (position['sector'] if position else '') or sector_value(data.get('sector'))  # an existing sector is kept
                db.execute('INSERT INTO paper_positions(user_id,identifier,name,shares,cost,price,quoted_at,group_name,sector) VALUES(?,?,?,?,?,?,0,?,?) ON CONFLICT(user_id,identifier,group_name) DO UPDATE SET name=excluded.name,shares=excluded.shares,cost=excluded.cost,price=excluded.price,quoted_at=0,sector=excluded.sector',
                           (user_id,identifier,name,quantity,cost,price,group,sector))
            envelopes.add_virtual_cash(db, user_id, group, *cash_change)
            db.execute("UPDATE paper_accounts SET usd_rate=CASE WHEN ?='USD' THEN ? ELSE usd_rate END WHERE user_id=?", (currency,rate,user_id))
            db.execute('INSERT INTO paper_trades(user_id,identifier,side,shares,price,recorded_at,group_name,currency,original_price,fx_rate) VALUES(?,?,?,?,?,?,?,?,?,?)',
                       (user_id,identifier,side,shares,price,int(time.time()*1000),group,currency,original_price,rate))
            self.snapshot(db,user_id)

    def set_cash(self, user_id, data):
        """Let the user correct a liquidity balance; no operation is journalled."""
        currency = data.get('currency', 'EUR')
        if currency not in ('EUR', 'USD'):
            raise ValueError('Choisissez EUR ou USD.')
        amount = positive_number(data.get('amount'), 'Montant des liquidités', allow_zero=True)
        with self.lock(user_id), self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            if not db.execute('SELECT 1 FROM paper_accounts WHERE user_id=?', (user_id,)).fetchone():
                raise ValueError('Créez d’abord votre portefeuille virtuel.')
            # The liquidity of one envelope (the "Virtuel" envelope when none is given, as before v1.5.3).
            group = envelopes.require(db, 'virtual', user_id, data.get('group') or envelopes.DEFAULT_VIRTUAL)
            envelopes.set_virtual_cash(db, user_id, group, currency, amount)
            self.snapshot(db, user_id)

    def import_positions(self, user_id, positions, cash, text, filename):
        with self.lock(user_id), self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            account = db.execute('SELECT 1 FROM paper_accounts WHERE user_id=?',(user_id,)).fetchone()
            if not account:
                capital = cash + sum(p['cost'] for p in positions)
                db.execute('INSERT INTO paper_accounts(user_id,initial_cash,cash,created_at) VALUES(?,?,?,?)',(user_id,capital,cash,int(time.time()*1000)))
            else:
                db.execute('UPDATE paper_accounts SET cash=?,cash_usd=0 WHERE user_id=?',(cash,user_id))
            db.execute('DELETE FROM paper_positions WHERE user_id=?',(user_id,))
            for p in positions:
                envelopes.ensure(db,'virtual',user_id,p['group'])
                db.execute('INSERT INTO paper_positions(user_id,identifier,name,shares,cost,price,quoted_at,group_name,sector) VALUES(?,?,?,?,?,?,?,?,?)',
                           (user_id,p['identifier'],p['name'],p['shares'],p['cost'],p['price'],p['quoted_at'],p['group'],sector_value(p.get('sector'))))
            db.execute('INSERT INTO paper_imports VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET csv_text=excluded.csv_text,filename=excluded.filename,imported_at=excluded.imported_at',
                       (user_id,text,filename[:200],int(time.time()*1000)))
            db.execute('UPDATE paper_envelopes SET cash=0,cash_usd=0 WHERE user_id=?',(user_id,))
            envelopes.reconcile_virtual(db,user_id)  # the imported cash goes to the "Virtuel" envelope
            self.snapshot(db,user_id)

    def edit_position(self, user_id, data):
        identifier = identifier_value(data.get('identifier'))
        group = str(data.get('group') or 'Virtuel')[:200]
        new_group = str(data.get('newGroup') or '').strip()[:200] or group
        shares = positive_number(data.get('shares'),'Nombre d’actions',1e9)
        currency = data.get('currency','EUR')
        if currency not in ('EUR','USD'):
            raise ValueError('Choisissez EUR ou USD.')
        original_pru = positive_number(data.get('pru'),'PRU',1e9,allow_zero=True)
        rate = positive_number(data.get('fxRate'),'Taux USD vers EUR',1e6) if currency=='USD' else 1.0
        pru = original_pru*rate
        if shares*pru > 1e12:
            raise ValueError('Coût de position trop élevé.')
        with self.lock(user_id), self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT 1 FROM paper_positions WHERE user_id=? AND identifier=? AND group_name=?',(user_id,identifier,group)).fetchone()
            if not row:
                raise ValueError('Cette position n’existe plus.')
            if new_group != group:
                new_group = envelopes.require(db, 'virtual', user_id, new_group)
            if new_group != group:
                if db.execute('SELECT 1 FROM paper_positions WHERE user_id=? AND identifier=? AND group_name=?',(user_id,identifier,new_group)).fetchone():
                    raise ValueError(f'{identifier} existe déjà dans l’enveloppe « {new_group} ».')
                for table in ('paper_positions','paper_trades','paper_asset_snapshots'):
                    db.execute(f'UPDATE OR IGNORE {table} SET group_name=? WHERE user_id=? AND identifier=? AND group_name=?',(new_group,user_id,identifier,group))
                group = new_group
            db.execute('UPDATE paper_positions SET shares=?,cost=? WHERE user_id=? AND identifier=? AND group_name=?',(shares,shares*pru,user_id,identifier,group))
            if 'sector' in data:
                db.execute('UPDATE paper_positions SET sector=? WHERE user_id=? AND identifier=? AND group_name=?',(sector_value(data.get('sector')),user_id,identifier,group))
            db.execute("INSERT INTO paper_trades(user_id,identifier,side,shares,price,recorded_at,group_name,original_price,currency,fx_rate) VALUES(?,?,'edit',?,?,?,?,?,?,?)",(user_id,identifier,shares,pru,int(time.time()*1000),group,original_pru,currency,rate))
            self.snapshot(db,user_id)

    def reset_graph(self, user_id):
        with self.lock(user_id), self.connect() as db:
            if not db.execute('SELECT 1 FROM paper_accounts WHERE user_id=?',(user_id,)).fetchone():
                raise ValueError('Aucun portefeuille virtuel à réinitialiser.')
            db.execute('DELETE FROM paper_snapshots WHERE user_id=?',(user_id,))
            db.execute('DELETE FROM paper_asset_snapshots WHERE user_id=?',(user_id,))
            self.snapshot(db,user_id)

    def reset_simulation(self, user_id, initial_cash):
        initial_cash = positive_number(initial_cash, 'Nouveau capital initial')
        with self.lock(user_id), self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            if not db.execute('SELECT 1 FROM paper_accounts WHERE user_id=?',(user_id,)).fetchone():
                raise ValueError('Aucune simulation virtuelle à réinitialiser.')
            for table in ('paper_positions','paper_trades','paper_snapshots','paper_imports','paper_quotes','paper_asset_snapshots','paper_market_history','paper_deposits'):
                db.execute(f'DELETE FROM {table} WHERE user_id=?',(user_id,))
            db.execute('UPDATE paper_accounts SET initial_cash=?,cash=?,cash_usd=0,created_at=? WHERE user_id=?',
                       (initial_cash,initial_cash,int(time.time()*1000),user_id))
            db.execute('UPDATE paper_envelopes SET cash=0,cash_usd=0 WHERE user_id=?',(user_id,))
            self._open_with_deposit(db, user_id, initial_cash, int(time.time()*1000))
            self.snapshot(db,user_id)

    def portfolio(self, user_id, refresh=False, fetch=True):
        """fetch=False answers from stored prices only and reports in quotesDue whether quotes are due."""
        # Without network there is nothing to serialise: do not wait for a refresh holding the lock.
        with (self.lock(user_id) if fetch else contextlib.nullcontext()):
            with self.connect() as db:
                account = db.execute('SELECT * FROM paper_accounts WHERE user_id=?', (user_id,)).fetchone()
                if not account:
                    return {'account':None,'positions':[],'trades':[],'series':[],'accountSeries':{}}
                positions = [dict(r) for r in db.execute('SELECT * FROM paper_positions WHERE user_id=? ORDER BY group_name,identifier',(user_id,))]
                imported = db.execute('SELECT filename FROM paper_imports WHERE user_id=?',(user_id,)).fetchone()
                saved_quotes = {r['identifier']:dict(r) for r in db.execute('SELECT * FROM paper_quotes WHERE user_id=?',(user_id,))}
                market_cache={}
                for r in db.execute('SELECT * FROM paper_market_history WHERE user_id=?',(user_id,)):
                    try:market_cache[r['identifier']]=json.loads(r['history_json'])
                    except (ValueError,TypeError):pass
                # Private ISINs (never quoted) of the user owning this book: their price is the one typed by hand.
                private = {r['identifier']:dict(r) for r in db.execute('SELECT identifier,name,price,updated_at FROM private_assets WHERE user_id=(SELECT user_id FROM paper_books WHERE key=?)',(user_id,))}
                basis_trades = {}
                for trade in db.execute('SELECT * FROM paper_trades WHERE user_id=? ORDER BY id',(user_id,)):
                    basis_trades.setdefault((trade['identifier'],trade['group_name']),[]).append(trade)
            now = int(time.time()*1000)
            due = [p for p in positions if p['identifier'] not in private and (refresh or now-p['quoted_at'] > 30*60*1000 or p['identifier'] not in saved_quotes or p['identifier'] not in market_cache)]
            quotes_due = bool(due)
            if not fetch:
                due = []
            def one(position):
                try:
                    return position['identifier'],self.quote(position['identifier'])
                except Exception:
                    return position['identifier'],None
            with ThreadPoolExecutor(max_workers=min(6,max(1,len(due)))) as pool:
                quotes = dict(pool.map(one,due))
            with self.connect() as db:
                repriced = False
                for p in positions:
                    quote = quotes.get(p['identifier'])
                    if p['identifier'] in private:
                        # Price typed by hand (EUR): no quote, no market history.
                        manual = private[p['identifier']]
                        if abs(p['price']-manual['price'])>1e-12 or p['quoted_at']!=manual['updated_at']:
                            db.execute('UPDATE paper_positions SET price=?,quoted_at=? WHERE user_id=? AND identifier=?',(manual['price'],manual['updated_at'],user_id,p['identifier']))
                            repriced = True
                        p.update(price=manual['price'],quoted_at=manual['updated_at'])
                        saved_quotes[p['identifier']] = {'currency':'EUR','fx_rate':1.0,'symbol':'Privé'}
                    elif quote:
                        p.update(price=quote['priceEur'],quoted_at=now)
                        db.execute('UPDATE paper_positions SET price=?,quoted_at=? WHERE user_id=? AND identifier=?',
                                   (p['price'],now,user_id,p['identifier']))
                        currency = quote.get('currency','EUR')
                        rate = quote.get('fxRate',1)
                        native_price = quote.get('originalPrice',p['price'])
                        symbol = quote.get('identifier',p['identifier'])
                        db.execute('INSERT INTO paper_quotes VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,identifier) DO UPDATE SET currency=excluded.currency,price=excluded.price,fx_rate=excluded.fx_rate,symbol=excluded.symbol',
                                   (user_id,p['identifier'],currency,native_price,rate,symbol))
                        saved_quotes[p['identifier']] = {'currency':currency,'fx_rate':rate,'symbol':symbol}
                        if quote.get('marketHistory'):
                            market_cache[p['identifier']]=quote['marketHistory']
                            db.execute('INSERT INTO paper_market_history VALUES(?,?,?) ON CONFLICT(user_id,identifier) DO UPDATE SET history_json=excluded.history_json',(user_id,p['identifier'],json.dumps(quote['marketHistory'],allow_nan=False)))
                    native = saved_quotes.get(p['identifier'])
                    p['quoteCurrency'] = native['currency'] if native else None
                    p['quoteFx'] = native['fx_rate'] if native else None
                    p['quotePrice'] = p['price']/native['fx_rate'] if native and native['fx_rate']>0 else None
                    p['quoteSymbol'] = native['symbol'] if native else None
                    p['quoteAvailable'] = bool(p['quoted_at']) and (p['identifier'] in private or p['identifier'] not in quotes or quote is not None)
                    p['isPrivate'] = p['identifier'] in private
                    p['value'] = p['shares']*p['price']
                    p['gain'] = p['value']-p['cost']
                    p['gainPercent'] = p['gain']/p['cost']*100 if p['cost'] else 0
                    p['pru'] = p['cost']/p['shares']
                    currency = p['quoteCurrency'] or 'EUR'
                    basis = native_pru_from_journal(basis_trades.get((p['identifier'],p['group_name']),[]),p,currency)
                    p['pruQuoteCurrency'] = currency
                    p['pruQuoteConverted'] = basis is None and currency!='EUR'
                    p['pruQuote'] = basis if basis is not None else p['pru']/(p['quoteFx'] or 1)
                    p['group'] = p['group_name']
                if any(quotes.values()) or repriced:
                    self.snapshot(db,user_id)
                for p in positions:
                    key = (p['identifier'],p['group_name'])
                    opened_at=holding_opened_at(basis_trades.get(key,[]),p,account['created_at'])
                    p['variations'] = market_variations(market_cache.get(p['identifier']),p['shares'],p['quoteFx'],opened_at)
                    p['icon'] = '/icons/'+p['identifier']+'.png'
                series = [{'time':r['recorded_at'],'value':r['value']} for r in db.execute('SELECT * FROM paper_snapshots WHERE user_id=? ORDER BY recorded_at',(user_id,))]
                # Value of each envelope over time (positions only; virtual cash belongs to no envelope).
                account_series = {}
                for r in db.execute('SELECT a.group_name,a.recorded_at,SUM(a.value) AS value FROM paper_asset_snapshots a JOIN paper_snapshots s ON s.user_id=a.user_id AND s.recorded_at=a.recorded_at WHERE a.user_id=? GROUP BY a.group_name,a.recorded_at ORDER BY a.recorded_at',(user_id,)):
                    account_series.setdefault(r['group_name'],[]).append({'time':r['recorded_at'],'value':r['value']})
                trades = [dict(r) for r in db.execute('SELECT * FROM paper_trades WHERE user_id=? ORDER BY id DESC',(user_id,))]
            account = dict(account)
            if self.usd_rate and fetch and (account['cash_usd'] or refresh):
                try:
                    rate = float(self.usd_rate())
                    if math.isfinite(rate) and rate > 0:
                        account['usd_rate'] = rate
                        with self.connect() as db:
                            db.execute('UPDATE paper_accounts SET usd_rate=? WHERE user_id=?', (rate,user_id))
                except Exception:
                    pass
            value = account['cash']+account['cash_usd']*account['usd_rate']+sum(p['value'] for p in positions)
            with self.connect() as db:
                deposit_list = envelopes.deposits(db, 'virtual', user_id)
                envelope_names = envelopes.names(db, 'virtual', user_id)
                envelope_cash = {name: envelopes.virtual_cash(db, user_id, name) for name in envelope_names}
            if not deposit_list and account['initial_cash'] > 0 and envelope_names:
                # Portfolios created before deposits were recorded (v1.5.2): their initial capital was the money put in.
                default = envelopes.DEFAULT_VIRTUAL if envelopes.DEFAULT_VIRTUAL in envelope_names else envelope_names[0]
                deposit_list = [{'time': account['created_at'], 'amount': account['initial_cash'], 'group': default}]
            rate = account['usd_rate'] or 1
            envelope_rows = [{'name':name,'cash':envelope_cash[name][0],'cashUsd':envelope_cash[name][1],
                              'value':sum(p['value'] for p in positions if p['group_name']==name)+envelope_cash[name][0]+envelope_cash[name][1]*rate,
                              'lines':sum(1 for p in positions if p['group_name']==name),
                              'deposits':sum(d['amount'] for d in deposit_list if d['group']==name)} for name in envelope_names]
            return {'account':account,'positions':positions,'trades':trades,'series':series,'accountSeries':account_series,
                    'envelopes':envelope_rows,'deposits':deposit_list,'depositTotal':sum(d['amount'] for d in deposit_list),
                    'value':value,'gain':value-account['initial_cash'],
                    'gainPercent':(value/account['initial_cash']-1)*100 if account['initial_cash'] else None,
                    'sourceName':imported['filename'] if imported else None,'updatedAt':now,'quotesDue':quotes_due and not fetch}


def compare_many(named, common=True):
    """Percent change of each series; observations are carried forward.

    named maps a line name to its [{'time','value'}] history; each point holds one percentage per name.
    common=True starts every line at the start of their shared history. Otherwise the timeline starts
    with the oldest line and each line is None until its own first observation, which is its base:
    a recently created portfolio does not cut the history of the others."""
    named = {name: series for name, series in named.items() if series} if not common else named
    if not named or any(not series for series in named.values()):
        return []
    start = max(series[0]['time'] for series in named.values()) if common else min(series[0]['time'] for series in named.values())
    firsts = {name: next((p['value'] for p in reversed(series) if p['time'] <= max(start, series[0]['time']))) for name, series in named.items()}
    if any(value <= 0 for value in firsts.values()):
        return []
    timeline = sorted({start} | {p['time'] for series in named.values() for p in series if p['time'] >= start})
    cursor = dict.fromkeys(named, 0)
    result = []
    for timestamp in timeline:
        point = {'time':timestamp}
        for name, series in named.items():
            if series[0]['time'] > timestamp:
                point[name] = None
                continue
            while cursor[name]+1 < len(series) and series[cursor[name]+1]['time'] <= timestamp:
                cursor[name] += 1
            point[name] = (series[cursor[name]]['value']/firsts[name]-1)*100
        result.append(point)
    return result


def compare_series(real, virtual):
    return compare_many({'real':real,'virtual':virtual})
