import unittest
from unittest import mock

import httpx
import sqlalchemy as sa
from sqlalchemy.orm import sessionmaker

from app.db.session import Base
from app.models.stock import Stock
from scripts import run_ingestion, seed_stocks


class SyncUniverseTests(unittest.TestCase):
    def setUp(self):
        engine = sa.create_engine("sqlite://")
        Base.metadata.create_all(engine)
        self.db = sessionmaker(bind=engine)()

    def sync(self, status, text):
        resp = httpx.Response(status, text=text, request=httpx.Request("GET", "https://example.test"))
        with mock.patch.object(seed_stocks.httpx, "get", return_value=resp):
            run_ingestion.sync_universe(self.db)

    def add_stock(self):
        self.db.add(Stock(symbol="OLD-RE", exchange="NSE", yf_ticker="OLD.NS", name="Old"))
        self.db.commit()

    def test_blocked_list_keeps_known_stocks(self):
        self.add_stock()
        self.sync(403, "Forbidden")
        self.assertEqual(self.db.query(Stock).count(), 1)

    def test_non_csv_page_is_rolled_back(self):
        self.add_stock()
        self.sync(200, "<html>\nblocked\n</html>")
        self.assertEqual(self.db.query(Stock).count(), 1)

    def test_empty_database_still_fails(self):
        with self.assertRaises(httpx.HTTPStatusError):
            self.sync(403, "Forbidden")


if __name__ == "__main__":
    unittest.main()
