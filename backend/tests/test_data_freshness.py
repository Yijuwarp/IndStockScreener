import datetime as dt
import unittest
from types import SimpleNamespace
from unittest import mock

import pandas as pd
import sqlalchemy as sa
from sqlalchemy.orm import sessionmaker

from app.db.migrations import migrate_new_columns
from app.db.session import Base
from app.models.stock import IndexPrice, MarketIndex, Stock
from app.services import ingestion
from app.services.bundle import build_bundle
from app.services.index_ingestion import seed_indexes, upsert_index_history


def make_db():
    engine = sa.create_engine("sqlite://")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)()


def history(end, closes):
    return pd.DataFrame(
        {c: [float(x) for x in closes] for c in ("Open", "High", "Low", "Close", "Volume")},
        index=pd.bdate_range(end=end, periods=len(closes), tz="Asia/Kolkata"),
    )


class IndexTests(unittest.TestCase):
    def setUp(self):
        self.db = make_db()

    def midcap(self):
        return self.db.query(MarketIndex).filter(MarketIndex.code == "NIFTYMIDCAP100").one()

    def test_ticker_change_drops_old_series(self):
        old = MarketIndex(code="NIFTYMIDCAP100", name="NIFTY Midcap 100", yf_ticker="^CRSMID",
                          current_price=20197.3, ema_21d=20197.3, last_updated=dt.date(2026, 9, 18))
        self.db.add(old)
        self.db.flush()
        self.db.add(IndexPrice(index_id=old.id, date=dt.date(2026, 9, 18), close=20197.3))
        self.db.commit()
        seed_indexes(self.db)
        idx = self.midcap()
        self.assertEqual(idx.yf_ticker, "NIFTY_MIDCAP_100.NS")
        self.assertIsNone(idx.current_price)
        self.assertIsNone(idx.ema_21d)
        self.assertEqual(self.db.query(IndexPrice).count(), 0)

    def test_single_close_runs_accumulate_until_average_is_real(self):
        seed_indexes(self.db)
        idx = self.midcap()
        full = history("2027-01-01", range(100, 121))  # 21 closes
        for i in range(20):
            upsert_index_history(self.db, idx, full.iloc[[i]])
        self.assertIsNone(idx.ema_21d)
        upsert_index_history(self.db, idx, full.iloc[[20]])
        self.assertAlmostEqual(idx.ema_21d, ingestion._ema(full["Close"], 21))
        self.assertIsNone(idx.ema_50d)
        self.assertEqual(idx.last_updated, dt.date(2027, 1, 1))

    def test_mid_session_close_is_corrected(self):
        seed_indexes(self.db)
        idx = self.midcap()
        upsert_index_history(self.db, idx, history("2027-01-01", [100]))
        upsert_index_history(self.db, idx, history("2027-01-01", [105]))
        self.assertEqual(idx.current_price, 105)
        self.assertEqual(self.db.query(IndexPrice).count(), 1)


class TradingDateTests(unittest.TestCase):
    def test_run_past_midnight_reports_trading_day_and_keeps_next_close(self):
        db = make_db()
        stock = Stock(symbol="TEST", exchange="NSE", yf_ticker="TEST.NS", name="Test")
        db.add(stock)
        db.commit()
        closes = [100.0] * 60 + [100.5]  # the last one is Thursday's close
        full = history("2026-12-31", closes)
        ticker = mock.Mock()
        ticker.get_info.return_value = {"marketCap": 1}

        def run(hist, today):
            class FakeDate(dt.date):
                @classmethod
                def today(cls):
                    return today

            fake_dt = SimpleNamespace(date=FakeDate, timedelta=dt.timedelta)
            with mock.patch.object(ingestion.yf, "Ticker", return_value=ticker), \
                 mock.patch.object(ingestion, "dt", fake_dt):
                ingestion.upsert_stock_history(db, stock, hist=hist)

        run(full.iloc[:-1], dt.date(2026, 12, 31))  # Wednesday's run, finishing on Thursday
        bundle = build_bundle(db)
        self.assertEqual(bundle["data_as_of"], dt.date(2026, 12, 30))
        self.assertEqual(bundle["refreshed_on"], dt.date(2026, 12, 31))

        run(full.iloc[-20:], dt.date(2026, 12, 31))  # Thursday's own run
        self.assertEqual(build_bundle(db)["data_as_of"], dt.date(2026, 12, 31))
        self.assertAlmostEqual(stock.ema_21d, ingestion._ema(full["Close"], 21))

    def test_falls_back_to_run_date_before_first_refresh(self):
        db = make_db()
        db.add(Stock(symbol="T", exchange="NSE", yf_ticker="T.NS", name="T", last_updated=dt.date(2026, 12, 31)))
        db.commit()
        self.assertEqual(build_bundle(db)["data_as_of"], dt.date(2026, 12, 31))


class MigrationTests(unittest.TestCase):
    def test_adds_column_to_existing_database_and_is_repeatable(self):
        engine = sa.create_engine("sqlite://", poolclass=sa.pool.StaticPool)
        Base.metadata.create_all(engine)
        with engine.begin() as conn:
            conn.execute(sa.text("ALTER TABLE stocks DROP COLUMN last_price_date"))
        migrate_new_columns(engine)
        migrate_new_columns(engine)
        self.assertIn("last_price_date", {c["name"] for c in sa.inspect(engine).get_columns("stocks")})


if __name__ == "__main__":
    unittest.main()
