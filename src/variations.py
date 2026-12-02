"""Per-position market-price movement, independent of cash flows."""
import math
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

PERIODS = {'1d':1, '7d':7, '1m':30, '3m':91, '1y':365, 'all':None}


def pack_market_history(market):
    if not market:
        return None
    meta=market.get('meta') or {}
    closes=(((market.get('indicators') or {}).get('quote') or [{}])[0].get('close') or [])
    bars=[[int(t),float(p)] for t,p in zip(market.get('timestamp') or [],closes)
          if isinstance(t,(int,float)) and isinstance(p,(int,float)) and math.isfinite(p) and p>0]
    bars.sort(key=lambda p:p[0])
    return {'price':meta.get('regularMarketPrice'),'asOf':meta.get('regularMarketTime') or (bars[-1][0] if bars else None),
            'timezone':meta.get('exchangeTimezoneName') or 'UTC','offset':meta.get('gmtoffset') or 0,
            'previousClose':meta.get('previousClose'),'bars':bars}


def market_variations(history, shares, fx_rate, opened_at=None, cash=False):
    result={key:{'amount':None,'percent':None,'since':None,'asOf':None} for key in PERIODS}
    if cash:
        return {key:{'amount':0,'percent':0,'since':None,'asOf':None} for key in PERIODS}
    if not history:
        return result
    current,as_of=history.get('price'),history.get('asOf')
    if not isinstance(current,(int,float)) or not math.isfinite(current) or current<=0 or not as_of:
        return result
    try:tz=ZoneInfo(history.get('timezone') or 'UTC')
    except (ZoneInfoNotFoundError,ValueError):tz=timezone(timedelta(seconds=history.get('offset') or 0))
    end_date=datetime.fromtimestamp(as_of,tz).date()
    bars=[(t,p,datetime.fromtimestamp(t,tz).date()) for t,p in history.get('bars',[]) if t<=as_of and p>0 and math.isfinite(p)]
    for name,days in PERIODS.items():
        ref=None
        if name=='1d':
            ref=next(((t,p) for t,p,d in reversed(bars) if d<end_date),None)
            if ref is None and isinstance(history.get('previousClose'),(int,float)) and history['previousClose']>0:
                ref=(None,history['previousClose'])
        elif name=='all':
            if opened_at is None:
                continue
            if opened_at>=as_of*1000:
                ref=(as_of,current)
            else:
                start_date=datetime.fromtimestamp(opened_at/1000,tz).date()
                ref=next(((t,p) for t,p,d in reversed(bars) if d<start_date),None)
        else:
            target=end_date-timedelta(days=days)
            ref=next(((t,p) for t,p,d in reversed(bars) if d<=target),None)
        if ref is None:
            continue
        timestamp,price=ref
        delta=current-price
        if math.isclose(current,price,rel_tol=1e-7,abs_tol=1e-8):delta=0.0
        amount=delta*shares*fx_rate if isinstance(fx_rate,(int,float)) and math.isfinite(fx_rate) and fx_rate>0 else None
        result[name]={'amount':amount,'percent':delta/price*100,'since':timestamp*1000 if timestamp is not None else None,'asOf':as_of*1000}
    return result


def holding_opened_at(trades, position, fallback):
    shares=0.0
    opened=None
    for trade in trades:
        if trade['side']=='buy':
            if shares<=1e-12:opened=trade['recorded_at']
            shares+=trade['shares']
        elif trade['side']=='sell':
            shares=max(0,shares-trade['shares'])
            if shares<=1e-12:opened=None
        elif trade['side']=='edit':
            shares=trade['shares']
            if opened is None:opened=fallback or trade['recorded_at']
    return opened if opened and math.isclose(shares,position['shares'],rel_tol=1e-9,abs_tol=1e-8) else fallback

