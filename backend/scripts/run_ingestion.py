"""Refresh historical prices + snapshot fields for every stock in the DB.

Run with: python -m scripts.run_ingestion [--full]

Default runs are incremental (short fetch window per stock, with automatic full
refetch for stocks whose prices were back-adjusted by a split/bonus). --full
forces a full-history refetch of everything -- run it weekly as a safety net.
"""
import sys

import httpx

from app.db.migrations import migrate_new_columns
from app.db.session import SessionLocal, engine, Base
from app.models.stock import Stock, WeeklyPrice, BreakoutMetrics, MarketIndex, IndexPrice
from app.services.ingestion import batch_upsert_stock_history, recompute_cap_categories
from app.services.index_ingestion import refresh_all_indexes
from scripts.seed_stocks import seed_nse


def sync_universe(db) -> None:
    """Pick up new listings from NSE. NSE sometimes refuses the download (HTTP 403);
    the stocks already stored can still be refreshed, so that isn't fatal."""
    try:
        seed_count = seed_nse(db)
    except (httpx.HTTPError, KeyError) as exc:  # KeyError: got a page that isn't the CSV
        db.rollback()
        if db.query(Stock.id).first() is None:
            raise  # nothing stored to refresh
        # "::warning::" shows up as an annotation on the GitHub Actions run.
        print(f"::warning::NSE stock list unavailable, refreshing known stocks only: {exc!r}".replace("\n", " "))
        return
    if seed_count > 0:
        print(f"Seeded {seed_count} new stocks.")


def main():
    Base.metadata.create_all(bind=engine)
    migrate_new_columns(engine)
    db = SessionLocal()
    try:
        print("Syncing stock universe from NSE...")
        sync_universe(db)

        if "--full" in sys.argv:
            # last_updated=None routes every stock through the full-history path.
            db.query(Stock).update({Stock.last_updated: None})
            db.commit()
        stocks = db.query(Stock).all()
        for i, (stock, error) in enumerate(batch_upsert_stock_history(db, stocks), 1):
            if error is None:
                print(f"[{i}/{len(stocks)}] updated {stock.yf_ticker}")
            else:
                print(f"[{i}/{len(stocks)}] FAILED {stock.yf_ticker}: {error}")
        recompute_cap_categories(db)
        refresh_all_indexes(db)
    finally:
        db.close()


if __name__ == "__main__":
    main()
