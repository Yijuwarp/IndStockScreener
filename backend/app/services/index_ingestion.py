"""Ingestion for the Index Check-in panel -- informational only, not wired into stock screening.

NIFTY 50, Midcap 100 and Midcap 50 are tracked. NIFTY Smallcap 100 has no yfinance
ticker that returns historical OHLC (^CNXSC resolves but only returns a single
snapshot row), so it's deferred until a non-yfinance data source is available.

Yahoo dropped ^CRSMID, and the working Midcap 100 ticker only returns the latest
close. Each run stores that close, and the averages are computed from the stored
closes once there are enough of them. Midcap 50 has full history on Yahoo, so it
shows midcap averages in the meantime.
"""
import pandas as pd
import yfinance as yf
from sqlalchemy.orm import Session

from app.models.stock import MarketIndex, IndexPrice
from app.services.ingestion import _ema

TRACKED_INDEXES = [
    {"code": "NIFTY50", "name": "NIFTY 50", "yf_ticker": "^NSEI"},
    {"code": "NIFTYMIDCAP100", "name": "NIFTY Midcap 100", "yf_ticker": "NIFTY_MIDCAP_100.NS"},
    {"code": "NIFTYMIDCAP50", "name": "NIFTY Midcap 50", "yf_ticker": "^NSEMDCP50"},
]

EMA_SPANS = (21, 50, 200, 300)


def seed_indexes(db: Session) -> None:
    for idx in TRACKED_INDEXES:
        existing = db.query(MarketIndex).filter(MarketIndex.code == idx["code"]).first()
        if existing is None:
            db.add(MarketIndex(**idx))
        elif existing.yf_ticker != idx["yf_ticker"]:
            # Closes stored under the old ticker can be a different series, so drop them.
            db.query(IndexPrice).filter(IndexPrice.index_id == existing.id).delete()
            existing.yf_ticker = idx["yf_ticker"]
            existing.current_price = None
            existing.last_updated = None
            for span in EMA_SPANS:
                setattr(existing, f"ema_{span}d", None)
    db.commit()


def upsert_index_history(db: Session, index: MarketIndex, hist: pd.DataFrame | None = None) -> None:
    if hist is None:
        hist = yf.Ticker(index.yf_ticker).history(period="max", auto_adjust=True)
    if hist.empty:
        return
    fetched = hist["Close"].dropna()
    if fetched.empty:
        return

    stored = {p.date: p for p in db.query(IndexPrice).filter(IndexPrice.index_id == index.id).all()}
    for idx_date, value in fetched.items():
        date, close = idx_date.date(), float(value)
        if date not in stored:
            stored[date] = IndexPrice(index_id=index.id, date=date, close=close)
            db.add(stored[date])
        elif stored[date].close != close:
            stored[date].close = close  # an earlier run may have stored a mid-session price
    db.flush()

    dates = sorted(d for d, p in stored.items() if p.close is not None)
    closes = pd.Series([stored[d].close for d in dates])
    index.current_price = float(closes.iloc[-1])
    for span in EMA_SPANS:
        # Over fewer closes than its span, an average just echoes the latest price.
        setattr(index, f"ema_{span}d", _ema(closes, span) if len(closes) >= span else None)
    index.last_updated = dates[-1]
    db.commit()


def refresh_all_indexes(db: Session) -> None:
    seed_indexes(db)
    for index in db.query(MarketIndex).all():
        try:
            upsert_index_history(db, index)
            if index.last_updated is None:
                print(f"WARNING: no data for index {index.yf_ticker}")
        except Exception as exc:
            db.rollback()
            print(f"FAILED index {index.yf_ticker}: {exc}")
