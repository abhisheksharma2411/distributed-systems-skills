"""Back-office list of the newest orders across all merchants."""

import heapq

from . import db
from .shard_router import SHARD_COUNT

PAGE_SIZE = 50


def newest_orders(page):
    per_shard = []
    for shard in range(SHARD_COUNT):
        rows = db.shard(shard).execute(
            "SELECT created_at, id, merchant_id, total FROM orders"
            " ORDER BY created_at DESC LIMIT %s OFFSET %s",
            (PAGE_SIZE, page * PAGE_SIZE),
        ).fetchall()
        per_shard.append(rows)
    merged = heapq.merge(*per_shard, key=lambda r: r[0], reverse=True)
    return list(merged)[:PAGE_SIZE]
