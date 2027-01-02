import datetime as dt
import os
import unittest
from unittest.mock import patch

import sqlalchemy as sa
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.session import Base
from app.models.stock import Stock
from app.services import freshness

CURRENT = freshness.most_recent_weekday(dt.date.today())
OLD = CURRENT - dt.timedelta(days=30)


class StartupFreshnessTests(unittest.TestCase):
    def refresh_started(self, dates) -> bool:
        """Run the startup check against stocks with these last_updated dates."""
        engine = sa.create_engine("sqlite://", poolclass=StaticPool)
        Base.metadata.create_all(engine)
        session = sessionmaker(bind=engine)
        db = session()
        for i, date in enumerate(dates):
            db.add(Stock(symbol=f"S{i}", exchange="NSE", yf_ticker=f"S{i}.NS", name=f"S{i}", last_updated=date))
        db.commit()
        db.close()
        env = {k: v for k, v in os.environ.items() if k != "DISABLE_SELF_REFRESH"}
        with (
            patch.object(freshness, "SessionLocal", session),
            patch.object(freshness, "status", freshness.RefreshStatus()),
            patch.object(freshness.threading, "Thread") as thread,
            patch.dict(os.environ, env, clear=True),
        ):
            freshness.check_and_refresh()
            return thread.called

    def test_current_data_with_a_few_duds_does_not_refresh(self):
        self.assertFalse(self.refresh_started([CURRENT] * 40 + [None] * 7 + [OLD] * 5))

    def test_old_data_refreshes(self):
        self.assertTrue(self.refresh_started([OLD] * 3))

    def test_refresh_that_died_partway_resumes(self):
        self.assertTrue(self.refresh_started([CURRENT] + [OLD] * 40))
        self.assertTrue(self.refresh_started([CURRENT] + [None] * 40))


if __name__ == "__main__":
    unittest.main()
