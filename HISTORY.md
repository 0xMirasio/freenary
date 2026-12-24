# Freenary — version history and plan

## 1.3.5

A portfolio snapshot is no longer recorded when some quotes are missing (a partial total had drawn a
alse drop from 22 486 € to 525 € on 19/11/2026; that point was removed from the history).

## 1.3.6
Import CSV / Export CSV moved to the profile menu; new "Exporter la base" JSON backup, re-importable from
the profile dialog (password required). Several virtual portfolios: create, rename, delete, switch from the header,
Gestion" view; the existing one became "Virtuel 1". Comparison: choose the virtual portfolios to plot, each line
starts at its own first observation.

## 1.3.7
Value charts: points placed at their real time, hour ticks on 1D (days / months on longer views),
time in the tooltip, readable value axis on flat lines.

## 1.4.0

"Valeur totale" renamed "Dashboard". Under the value chart: performance (%) line with
1J/7J/1M/3M/6M/YTD/Tout, and performance bars D (31 days) / M (12 months) / Y (up to 20 years), green up / red
down with the % above each bar. Duplicate 1A period removed (same as YTD). Highest / lowest point with a dotted line
on the value and performance charts (not on the comparison). Same bars on the comparison, one colour per portfolio.
"Bilan des positions" synthesis moved to the bottom of "Mes investissements"; the tab becomes "Historique".

## 1.4.1

Explanatory sub-texts removed (comparison base and explanation, "Somme des plus et moins-values latentes…",
"Variation du cours appliquée…", "Saisissez l'ISIN ou le ticker…", "Valeurs au dernier cours connu…", dialog
help lines). Column "Prix actuel · devise de cotation" → "Prix actuel". Real and virtual journals show the logo (when
saved) and the stock name, then identifier · envelope.

## 1.4.2

"Ajouter une opération" of a virtual portfolio uses the "Virtuel" envelope by default. Envelope and sector fields
autocomplete from every value already typed (real CSV, real operations, all virtual portfolios), one entry per name
whatever its case (e.g. "CTO De" → "CTO DEGIRO", "Neo" → "Neocloud").

## 1.4.3

Page switches no longer re-sync for nothing. The real portfolio cache (30 min) never served: the stored CSV has CRLF
line endings, the text comparison never matched, the file was rewritten on every request and its new mtime
invalidated the cache. It is now compared as bytes (/api/portfolio: 1.2–2.4 s → 6 ms). An expired cache is served at
once and refreshed in the background (stale while revalidate), virtual portfolios read stored prices and fetch due
quotes in the background, and the sync indicator only appears when a request takes more than 400 ms.

## 1.4.4

Fix: a brand-new virtual portfolio (a single value point) crashed the Dashboard charts ("ticks is undefined"), which
stopped the page before its investments table (and the cash line) was drawn. HTML pages are sent with
`Cache-Control: no-cache` so a deploy is picked up without a hard refresh. "Performance par période": every bar shows
its % in small, above a rise and below a fall, in the bar's colour (also with several portfolios).

## 1.5.0

The view the user leaves is restored when coming back, on every page and every device: Dashboard tab, value chart
period, performance period and D/M/Y, positions grouping / variation / sort (real and virtual), displayed virtual
portfolio, compared portfolios and comparison period, TradingView instrument, period, volume, pre/post, trades and PRU
options, news time. Stored server-side (table `view_state`), included in the database export; on import the saved
virtual portfolio keys follow the new keys.

## 1.5.1

Dashboard (real and virtual): under "Performance par période", a chart "Par enveloppe" shows the value or the
performance (%) of each envelope over 1J/7J/1M/3M/6M/YTD/Tout. Envelopes are toggled with chips and can be
overlaid; envelopes, measure and period are kept in the view state. Real envelope histories only use complete
snapshots (no false drop from an old partial one); virtual envelopes count positions only (cash has no envelope).

## 1.5.2

Envelopes and deposits. Envelopes are managed in "Gestion" (real: new tab; virtual: per displayed portfolio): create,
rename (positions, journal, deposits and history follow), delete when empty. Existing envelopes were created from the
data (real: CTO DEGIRO, CTO REVOLUT, PEA Fortuneo; virtual: "Virtuel" in each portfolio); an imported CSV brings its
envelopes. Operations and deposits require an existing envelope (chosen in a list). A real purchase is now paid with
its envelope's cash (dollars first for a dollar purchase) and refused without enough cash: "Faire un versement" (under
"Ajouter un achat", real and virtual) credits an envelope and is recorded. Existing data starts at 0 € deposited; a new
virtual portfolio records its initial capital as a deposit. Dashboard: total deposits and value − deposits gap, a blue
dashed line of cumulated deposits on the value chart and per envelope, and small toggles on the charts (Plus haut,
Plus bas, Versements, Texte %), kept in the view state.

## 1.5.3

Liquidity per envelope. "Gestion" can set each envelope's available cash (real and virtual), and "Mes investissements"
shows one liquidity line per envelope (at 0 € when empty). Virtual cash now belongs to envelopes like real cash: a
purchase uses its envelope's cash, a sale or a deposit credits it, the portfolio cash is their sum; existing virtual
cash went to the "Virtuel" envelope. Fixes: a virtual envelope's value now includes its cash (US_Tech_b100k "Virtuel"
= 104 184,70 € = the portfolio, not 103 989,66 €), and its history includes the cash too, rebuilt from past snapshots
(the "Par enveloppe" low was 18 970 € instead of 90 947 €); a fully sold position keeps its past values in its envelope's
history.

## 1.5.4

The old "Avec quel capital commencer ?" panel of the virtual page is gone: portfolios and envelopes are created in
"Gestion". Without any virtual portfolio the page shows only "Gestion"; envelopes and deposits need a portfolio. New
`src/scripts/seed_demo.py` rebuilds the demo account user / user: real portfolio (PEA Boursorama, CTO Trade
Republic, PER Linxea), virtual portfolios "Tech US 50k" (CTO Tech, PEA Europe) and "Dividendes 30k" (Rendement),
deposits and purchases spread over ~13 months, daily history valued with real Yahoo closes.

## 1.5.5

Performance corrected for deposits (time-weighted): a deposit or a withdrawal is neither a gain nor a loss. Applies to
the Dashboard header (period gain = value change − deposits of the period), the performance line, the D/M/Y bars,
"Par enveloppe" in performance and the comparison. The Dashboard shows "Plus-value totale" = value − deposits (and % of
deposits), detailed as latent (open positions vs their cost) and realised (the rest: sales, dividends, fees); without
recorded deposits only the latent gain is shown. "Gestion" shows the gain of each envelope (value − deposits).

Account thibault_poncetta (no bump): real history rebuilt from the Degiro, Fortuneo and Revolut exports back to
03/02/2025 (daily values, 168 broker operations, 28 647 € of deposits incl. 2 361 € inferred for Fortuneo after its cash
export stops on 18/09/2026); rebuilt deposits made after the 17:35 daily point are dated 17:30 that day.

## 1.5.6

"Plus / moins-value générale" (Bilan des positions, real and virtual, and the comparison) shows the realised gain and
the total gain (value − deposits, % of deposits) next to the latent one, overall and per envelope (Latente,
Performance, Réalisée, Totale). Virtual portfolios created before deposits were recorded count their initial capital
as their deposit.

## 1.5.7

"Historique" (real and virtual) lists deposits and withdrawals in the journal, by date among the operations, with
their envelope and amount.

## 1.5.8

Logos. Downloaded logos were written inside the container and lost at every deploy; they were only fetched again when a
quote was refreshed, so many tickers (NVDA, NBIS… in US_Datacenter_b100K) showed no logo. They are now kept in
`state/icons` (a persistent volume), the missing ones are looked up in the background at startup and whenever a virtual
portfolio is shown (one retry per 6 h), and more sources are tried: the stock-logo service by symbol, then without the
exchange suffix (ASML.AS → ASML), then the favicon of the issuer's site deduced from the name (iShares, Amundi, VanEck,
JPMorgan, Anthropic, SpaceX…).

## 1.5.9

Private ISINs: instruments the site does not track (employee savings funds, unlisted holdings). In "Ajouter une
opération" (real and virtual) a "ISIN privé (non suivi)" switch replaces the ISIN by a free name: nothing is looked up
(no quote, no logo, no market history, euros only) and the first operation's price becomes its price. The site gives it
an identifier `PRIV-<NAME>` shared by the real and the virtual portfolios of the user. A new "ISIN privés" tab (next to
"Gestion", real and virtual) lists them with their price, last update (red after 30 days), where they are held, and lets
the user change the price (the portfolios are revalued at once and the history records it) or delete the unused ones.
Private ISINs are left out of TradingView, of the tracked quotes count and of the news; they are part of the profile
backup (table `private_assets`).

## 1.6.0

Dashboard (real and virtual): more compact, two charts side by side on a computer. New "Performance par action" map
(treemap): one rectangle per holding, its area proportional to its movement over the period, green up / red down, for
1J/7J/1M/3M/1A (price movement of the shares held) or Tout (total gain against cost), sized by % or by € (saved).
Per-period bar labels are written upwards in narrow slots.

Fix: TradingView operation markers were missing when the trade was newer than the last cached candle, when it had been
recorded under the ISIN while the chart is the ticker (or the reverse), and for every virtual portfolio but the first.

## 1.6.1

"Modifier" (real and virtual) gets "Supprimer la ligne", for a line entered by mistake: the line, its operations and
its history are erased and the money of its purchases returns to the envelope (a line with sales must be sold
instead). Fix: a ticker without exchange suffix now resolves to that ticker ("LQQ" → LQQ.PA), not to the first search
hit (LQQ3.L, a 3x product quoted in pence, which had inflated the portfolio by about 92 000 €).

## 1.6.2

"Supprimer la ligne" no longer gives any cash back. A line created the same day (typing mistake) also loses its
operations and graph points; an older line keeps its journal and past history. "Performance par action" is a centred
square map with logos and company names instead of tickers or fund codes. The TradingView details of a virtual
operation name its virtual portfolio.

## 1.6.3

On a computer (not on touch screens), the graph under the mouse gets a soft translucent blue halo (dashboard,
comparison, allocation and TradingView charts).

## 1.6.4

Live prices: "1J" compares the current price with the true previous close, even when Yahoo's daily series misses a
session (no 22/12 close on US stocks made Nebius show two sessions, in red). Before the open, yesterday's session is
shown. Quotes are refreshed after 5 minutes (15 minutes at most before the page waits for current ones), and open
pages reload every 5 minutes. "Performance par action" counts shares bought during the period since their purchase
only (NVIDIA bought this week no longer shows the 3-month price drop).

## 1.6.5

"Ajouter une opération" redesigned: two compact cards side by side (purchase and deposit), fields in a grid, a switch
for private ISINs, the save button at the bottom right. "Dividendes à venir": a ring chart of each holding's share of
the 12-month dividends, and logos in the list. The blue hover halo also highlights the line under the mouse in "Mes
investissements", "Historique", the envelopes of "Gestion" and "ISIN privés" (computers only).

## 1.6.6

The "Performance par action" card is sized to its square map (no more wide empty sides).

## 1.6.7

Envelope view (click on an envelope in "Mes investissements"): deposits are no longer counted as gains. "Depuis le début
du suivi" (value minus first recorded value, +1217 % on a PEA funded step by step) is replaced by deposits, total gain
(value minus deposits), latent and realised gain, and the deposit-corrected performance. The chart draws the deposits
as a dashed line.

## 1.7.0

Interface size: a "Petit / Moyen / Grand" slider in the account menu scales the whole interface (kept per device; the
price chart keeps its own scale so the crosshair stays under the pointer). "Mes investissements" is much more compact:
rows of 45 px instead of about 80 (the share count, already in its own column, is no longer repeated under the name) and
a shorter page header.

## 1.7.1

Phone version (the computer site is unchanged: it only applies to touch screens of phone size). Navigation in a bottom
bar, safe areas for the notch and the home bar, tables shown as cards, dialogs as bottom sheets, 16 px fields so iOS does
not zoom on them, a tall price chart on TradingView, portrait and landscape layouts, and the version next to the logo.
Checked in Chromium at 320 to 430 px wide and in landscape, with simulated safe areas; not on a real iPhone.

## 1.7.2

Phone: the TradingView toolbar wraps so that no tool is off screen, the chart takes the remaining height, and the header
stays below the notch. Added to the home screen, Freenary now stays in app mode when changing page (web app manifest):
remove the old home-screen icon and add it again for this to apply.

## 1.7.3

The green candlestick logo replaces the "F" in the header and appears on the phone sign-in page. The home-screen icon
addresses change so that iOS drops the cached image.

## 1.7.4

TradingView laid out like the TradingView app: each row of the watch list shows ticker and name, price, day change and,
outside the session, the pre or post-market price and change (sun or moon). The chart header shows the price, the
change ("at close" or "live") and the pre/post-market line. On a phone the list is the page; touching a share raises its
chart in a sheet that is pulled down to close, with periods and tools grouped under the chart. A row is moved by its
logo so that the list scrolls under the finger.
Sections have icons; on a phone they are a bar at the bottom, above the main one. "ISIN privés" is now part of "Gestion".

## 1.7.5

News: each story is a card (logo, share name, relative date, bullish / neutral / bearish badge, importance dots) with the
text folded under "Lire la suite"; two columns on a computer, an opened story takes the full width. The two sections have
icons and form the bottom bar on a phone.

## 1.7.6

"Gestion" and "Générer tâches planifiées" have a toothed-wheel icon (the former one looked like a sun).

## 1.7.7

Pre-market and post-market prices are read from Yahoo's quote feed: the chart feed did not carry the current
pre-market, so the line was missing. After the post-market the last price stays until the next pre-market.
On a phone the price axis of a chart can be dragged with a finger: nothing scrolls behind the open sheet.
The notes under the chart are gone; the chart library's credit, which its licence asks for, is in the account menu.

## 1.7.8

News are filtered with a row of chips, logo and ticker, sorted by ticker; cards show the ticker instead of the ISIN.
A logo drawn in white gets a dark background there.

## 1.7.9

The news filter is a drop-down list again, each line with logo, ticker and share name.
