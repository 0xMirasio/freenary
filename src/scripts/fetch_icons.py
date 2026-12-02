#!/usr/bin/env python3
import csv
import json
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
CSV_PATH = ROOT.parent / "data" / "demo.csv"
OUT = ROOT / "public" / "icons"
OUT.mkdir(parents=True, exist_ok=True)

DOMAINS = {
    "FR0011871110": "amundietf.fr", "FR0010342592": "amundietf.fr",
    "YDX": "nebius.com", "2DG": "sivers-semiconductors.com", "X1B": "haffner-energy.com",
    "IE000U9J8HX9": "am.jpmorgan.com", "MRVL": "marvell.com", "PNG": "krakenrobotics.com",
    "AVGO": "broadcom.com", "IE000T8QD852": "yieldmaxetfs.com",
    "IE00BMC38736": "vaneck.com", "AAOI": "ao-inc.com",
    "QS0004033864": "natixis.com", "QS0004034789": "natixis.com",
    "QS0004036743": "natixis.com", "QS0004038475": "natixis.com",
    "FY0000122549": "natixis.com", "FR0012355113": "lazardfreresgestion.fr",
}

with CSV_PATH.open(encoding="utf-8-sig", newline="") as stream:
    assets = list(csv.DictReader(stream, delimiter=";"))

seen = set()
for raw in assets:
    asset = {str(key or "").strip().lower(): str(value or "").strip() for key, value in raw.items() if key}
    identifier = asset.get("isin") or asset.get("indicatif") or ""
    if not identifier or identifier == "LIQUIDITY_EURO" or identifier in seen:
        continue
    seen.add(identifier)
    domain = asset.get("icon_domain") or DOMAINS.get(identifier)
    symbol = None
    try:
        search_url = f"https://query1.finance.yahoo.com/v1/finance/search?q={quote(identifier)}&quotesCount=5&newsCount=0"
        with urlopen(Request(search_url, headers={"User-Agent": "Mozilla/5.0"}), timeout=8) as response:
            quotes = json.load(response).get("quotes") or []
        symbol = next((item.get("symbol") for item in quotes if item.get("symbol")), None)
    except Exception:
        pass
    providers = []
    if symbol:
        providers.append(f"https://financialmodelingprep.com/image-stock/{quote(symbol)}.png")
    if domain:
        providers.extend([
            f"https://www.google.com/s2/favicons?domain_url=https%3A%2F%2Fwww.{quote(domain)}&sz=128",
            f"https://www.google.com/s2/favicons?domain={quote(domain)}&sz=128",
            f"https://icons.duckduckgo.com/ip3/{quote(domain)}.ico",
        ])
    for url in providers:
        try:
            request = Request(url, headers={"User-Agent": "Mozilla/5.0 Freenary/2.0"})
            with urlopen(request, timeout=8) as response:
                data = response.read()
            if len(data) < 100:
                continue
            (OUT / f"{identifier}.png").write_bytes(data)
            print(f"saved {identifier} from {symbol or domain}")
            break
        except Exception:
            continue
    else:
        print(f"failed {identifier}: providers unavailable")
