"""Invoice pages. `cache` is the shared Redis client."""

import json

from . import db
from .clients import cache


def get_invoice(number):
    key = f"invoice:{number}"
    cached = cache.get(key)
    if cached is not None:
        return json.loads(cached)
    with db.connection() as conn:
        row = conn.execute(
            "SELECT number, customer, total, status FROM invoices WHERE number = %s",
            (number,),
        ).fetchone()
    if row is None:
        return None
    invoice = dict(zip(("number", "customer", "total", "status"), row))
    cache.set(key, json.dumps(invoice), ex=300)
    return invoice


def dashboard():
    with db.connection() as conn:
        open_total = conn.execute(
            "SELECT coalesce(sum(total), 0) FROM invoices WHERE status = 'open'"
        ).fetchone()[0]
        newest = conn.execute(
            "SELECT number, customer, total FROM invoices ORDER BY issued_on DESC LIMIT 5"
        ).fetchall()
        return {"open_total": open_total, "newest": newest}


def insights():
    with db.connection() as conn:
        return conn.execute("SELECT month, total FROM monthly_revenue ORDER BY month").fetchall()
