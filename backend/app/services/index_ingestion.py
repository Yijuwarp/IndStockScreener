"""Ingestion for the Index Check-in panel and the market-regime banner.

NIFTY 50 comes from yfinance. NIFTY Midcap 100 and Smallcap 100 come from NSE's own
daily index files: Yahoo dropped the Midcap ticker (^CRSMID) in September 2026, after
a last response holding one bogus bar that left all four EMAs equal to the price, and
has never served history for Smallcap (^CNXSC).
"""
import csv
import datetime as dt
import io
from concurrent.futures import ThreadPoolExecutor

import httpx
import pandas as pd
import yfinance as yf
from sqlalchemy.orm import Session

from app.models.stock import MarketIndex, IndexPrice
from app.services.ingestion import _ema

# yf_ticker is a unique, non-null column, so the NSE-sourced indexes keep their
# unusable Yahoo tickers as identifiers.
TRACKED_INDEXES = [
    {"code": "NIFTY50", "name": "NIFTY 50", "yf_ticker": "^NSEI"},
    {"code": "NIFTYMIDCAP100", "name": "NIFTY Midcap 100", "yf_ticker": "^CRSMID"},
    {"code": "NIFTYSMALLCAP100", "name": "NIFTY Smallcap 100", "yf_ticker": "^CNXSC"},
]

# Indexes read from NSE's daily files, by their (case-insensitive) name in those files.
NSE_INDEX_NAMES = {
    "NIFTYMIDCAP100": "nifty midcap 100",
    "NIFTYSMALLCAP100": "nifty smallcap 100",
}

NSE_INDEX_CLOSE_URL = "https://nsearchives.nseindia.com/content/indices/ind_close_all_{:%d%m%Y}.csv"
NSE_HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
NSE_LOOKBACK_DAYS = 1100  # ~3 years: enough for a 300-day EMA to settle on a fresh DB
NSE_WORKERS = 6

# The longest EMA spans 300 bars; anything shorter is a broken response, not a history.
MIN_BARS = 300
# NSE halts trading at a 20% index move, so a bigger daily jump is bad data.
MAX_DAILY_MOVE = 0.20


def seed_indexes(db: Session) -> None:
    for idx in TRACKED_INDEXES:
        existing = db.query(MarketIndex).filter(MarketIndex.code == idx["code"]).first()
        if existing is None:
            db.add(MarketIndex(**idx))
    db.commit()


def _apply_closes(index: MarketIndex, close: pd.Series) -> None:
    """Set price and EMAs from a date-indexed, ascending close series."""
    if len(close) < MIN_BARS:
        raise ValueError(f"only {len(close)} daily closes, need {MIN_BARS}")
    index.current_price = float(close.iloc[-1])
    index.ema_21d = _ema(close, 21)
    index.ema_50d = _ema(close, 50)
    index.ema_200d = _ema(close, 200)
    index.ema_300d = _ema(close, 300)
    # The last bar's date, not today's: a feed that stops must look stopped.
    index.last_updated = close.index[-1]


def _upsert_from_yahoo(db: Session, index: MarketIndex) -> None:
    hist = yf.Ticker(index.yf_ticker).history(period="max", auto_adjust=True)
    close = hist["Close"].dropna() if not hist.empty else pd.Series(dtype=float)
    close.index = [d.date() for d in close.index]
    _apply_closes(index, close)

    existing_dates = {
        d for (d,) in db.query(IndexPrice.date).filter(IndexPrice.index_id == index.id).all()
    }
    for date, value in close.items():
        if date not in existing_dates:
            db.add(IndexPrice(index_id=index.id, date=date, close=float(value)))


def parse_nse_close(text: str, index_name: str, date: dt.date) -> float | None:
    """Closing value of one index from an NSE daily index file, or None if absent."""
    for row in csv.DictReader(io.StringIO(text)):
        if (row.get("Index Name") or "").strip().lower() != index_name:
            continue
        if (row.get("Index Date") or "").strip() != f"{date:%d-%m-%Y}":
            return None
        try:
            return float(row["Closing Index Value"])
        except (KeyError, TypeError, ValueError):
            return None
    return None


def fetch_nse_closes(index_name: str, dates: list[dt.date]) -> dict[dt.date, float]:
    """Closes for the given dates. Holidays have no file and are simply left out."""
    def fetch(client: httpx.Client, date: dt.date) -> float | None:
        for _attempt in range(2):
            try:
                resp = client.get(NSE_INDEX_CLOSE_URL.format(date))
            except httpx.HTTPError:
                continue
            return parse_nse_close(resp.text, index_name, date) if resp.status_code == 200 else None
        return None

    with httpx.Client(headers=NSE_HEADERS, timeout=15, follow_redirects=True) as client:
        with ThreadPoolExecutor(NSE_WORKERS) as pool:
            closes = list(pool.map(lambda d: fetch(client, d), dates))
    return {d: c for d, c in zip(dates, closes) if c is not None}


def _upsert_from_nse(db: Session, index: MarketIndex, today: dt.date) -> None:
    rows = (
        db.query(IndexPrice)
        .filter(IndexPrice.index_id == index.id, IndexPrice.close.isnot(None))
        .order_by(IndexPrice.date)
        .all()
    )
    # Drop impossible jumps; the missing-day fetch below restores the real value.
    closes: dict[dt.date, float] = {}
    prev = None
    for row in rows:
        if prev is not None and abs(row.close / prev - 1) > MAX_DAILY_MOVE:
            db.delete(row)
            continue
        closes[row.date] = prev = row.close
    db.flush()

    window = [today - dt.timedelta(days=n) for n in range(NSE_LOOKBACK_DAYS, -1, -1)]
    missing = [d for d in window if d.weekday() < 5 and d not in closes]
    fetched = fetch_nse_closes(NSE_INDEX_NAMES[index.code], missing)
    for date, value in fetched.items():
        db.add(IndexPrice(index_id=index.id, date=date, close=value))
    closes.update(fetched)

    _apply_closes(index, pd.Series(closes, dtype=float).sort_index())


def upsert_index_history(db: Session, index: MarketIndex, today: dt.date | None = None) -> None:
    if index.code in NSE_INDEX_NAMES:
        _upsert_from_nse(db, index, today or dt.date.today())
    else:
        _upsert_from_yahoo(db, index)
    db.commit()


def refresh_all_indexes(db: Session) -> None:
    seed_indexes(db)
    for index in db.query(MarketIndex).all():
        name = index.name
        try:
            upsert_index_history(db, index)
            print(f"Index {name}: {index.current_price:.2f} as of {index.last_updated}")
        except Exception as exc:
            # One broken feed must not stop the rest, but it must show up in the run log.
            db.rollback()
            print(f"Index {name} FAILED: {exc!r}")
