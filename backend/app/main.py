import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from app.db.migrations import migrate_new_columns
from app.db.session import Base, engine
from app.routers import stocks, indexes
from app.services.freshness import check_and_refresh, status

app = FastAPI(title="Momentum Stock Screener API")

_cors_origins = os.environ.get("CORS_ORIGINS", "*").split(",")

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.add_middleware(GZipMiddleware, minimum_size=1000)

app.include_router(stocks.router)
app.include_router(indexes.router)


@app.on_event("startup")
def on_startup():
    Base.metadata.create_all(bind=engine)  # dev-mode: no migrations yet, just ensure schema exists
    migrate_new_columns(engine)
    check_and_refresh()


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/status")
def get_status():
    return {"refreshing": status.refreshing, "data_as_of": status.data_as_of}
