import datetime as dt
import unittest
from unittest.mock import patch

import pandas as pd
import sqlalchemy as sa
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.models.stock import IndexPrice, MarketIndex
from app.services import index_ingestion as ii

TODAY = dt.date(2027, 1, 1)
CSV = (
    "Index Name,Index Date,Open Index Value,High Index Value,Low Index Value,Closing Index Value\n"
    "Nifty Midcap 50,01-01-2027,1,1,1,17684.15\n"
    "NIFTY Midcap 100,01-01-2027,1,1,1,60795.45\n"
)


def weekdays(n: int, end: dt.date) -> list[dt.date]:
    days, d = [], end
    while len(days) < n:
        if d.weekday() < 5:
            days.append(d)
        d -= dt.timedelta(days=1)
    return days[::-1]


class ParseNseCloseTests(unittest.TestCase):
    def test_exact_index_and_date(self):
        self.assertEqual(ii.parse_nse_close(CSV, "nifty midcap 100", TODAY), 60795.45)
        self.assertIsNone(ii.parse_nse_close(CSV, "nifty midcap 100", dt.date(2026, 12, 31)))
        self.assertIsNone(ii.parse_nse_close("<html>blocked</html>", "nifty midcap 100", TODAY))


class IndexIngestionTests(unittest.TestCase):
    def setUp(self):
        engine = sa.create_engine("sqlite://")
        Base.metadata.create_all(engine)
        self.db = sessionmaker(bind=engine)()
        ii.seed_indexes(self.db)
        self.midcap = self.db.query(MarketIndex).filter_by(code="NIFTYMIDCAP100").one()
        self.nifty = self.db.query(MarketIndex).filter_by(code="NIFTY50").one()

    def tearDown(self):
        self.db.close()

    def test_nse_fills_gap_and_replaces_bogus_bar(self):
        days = weekdays(400, TODAY)
        bogus = days[300]
        for d in days[:300]:
            self.db.add(IndexPrice(index_id=self.midcap.id, date=d, close=60000.0))
        self.db.add(IndexPrice(index_id=self.midcap.id, date=bogus, close=20197.3))
        self.db.commit()

        def fake_fetch(_name, dates):
            return {d: 61000.0 for d in dates if d >= bogus}

        with patch.object(ii, "fetch_nse_closes", fake_fetch):
            ii.upsert_index_history(self.db, self.midcap, TODAY)

        self.assertEqual(self.midcap.current_price, 61000.0)
        self.assertEqual(self.midcap.last_updated, TODAY)
        self.assertTrue(60000 < self.midcap.ema_300d < self.midcap.ema_21d < 61000)
        restored = self.db.query(IndexPrice).filter_by(index_id=self.midcap.id, date=bogus).one()
        self.assertEqual(restored.close, 61000.0)

    def test_last_updated_stays_at_last_bar_when_feed_stops(self):
        days = weekdays(400, TODAY)[:350]
        for d in days:
            self.db.add(IndexPrice(index_id=self.midcap.id, date=d, close=60000.0))
        self.db.commit()
        with patch.object(ii, "fetch_nse_closes", lambda _n, _d: {}):
            ii.upsert_index_history(self.db, self.midcap, TODAY)
        self.assertEqual(self.midcap.last_updated, days[-1])

    def test_short_yahoo_response_keeps_previous_values(self):
        self.nifty.current_price, self.nifty.ema_21d = 25000.0, 24900.0
        self.db.commit()
        one_bar = pd.DataFrame({"Close": [20197.3]}, index=pd.to_datetime(["2026-09-18"]))
        with patch.object(ii.yf, "Ticker") as ticker, patch.object(ii, "fetch_nse_closes", lambda _n, _d: {}):
            ticker.return_value.history.return_value = one_bar
            ii.refresh_all_indexes(self.db)
        self.assertEqual((self.nifty.current_price, self.nifty.ema_21d), (25000.0, 24900.0))
        self.assertEqual(self.db.query(IndexPrice).count(), 0)


if __name__ == "__main__":
    unittest.main()
