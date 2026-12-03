"""Copy changed orders into the warehouse. Runs every minute."""

from orders.db import replica
from orders.state import redis
from orders.warehouse import warehouse

PAGE = 1000


def run():
    since = redis.get("orders_sync:since") or "1970-01-01 00:00:00"
    while True:
        rows = replica.execute(
            "SELECT id, merchant_id, customer_id, status, total, created_at, updated_at "
            "FROM orders WHERE updated_at > %s ORDER BY updated_at LIMIT %s",
            (since, PAGE),
        ).fetchall()
        if not rows:
            return
        since = str(rows[-1]["updated_at"])
        redis.set("orders_sync:since", since)
        warehouse.load_async("orders", rows)  # INSERT ... ON CONFLICT (id) DO UPDATE
