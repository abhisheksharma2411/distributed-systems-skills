"""Nightly load of orders from every shard into the warehouse."""

from . import db, warehouse


def run(since):
    for shard in range(4):
        rows = db.shard(shard).execute(
            "SELECT id, merchant_id, total, created_at FROM orders WHERE created_at >= %s",
            (since,),
        ).fetchall()
        # Upsert, so that re-running a night is harmless.
        warehouse.merge("analytics.orders", rows, key="id")
