"""Warehouse writes. One INSERT per event, one pooled connection per writer thread."""

import os

from psycopg_pool import ConnectionPool

CONCURRENCY = int(os.environ.get("CONCURRENCY", "48"))

pool = ConnectionPool(
    os.environ["WAREHOUSE_DB_URL"],
    min_size=CONCURRENCY,
    max_size=CONCURRENCY,
    kwargs={"autocommit": True},
)


def insert_event(event: dict) -> None:
    with pool.connection() as conn:
        conn.execute(
            "INSERT INTO order_events (id, order_id, kind, body) VALUES (%s, %s, %s, %s)"
            " ON CONFLICT (id) DO NOTHING",
            (event["id"], event["order_id"], event["kind"], event),
        )
