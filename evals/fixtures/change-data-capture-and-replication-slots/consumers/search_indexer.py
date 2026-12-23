"""Keeps the order search index in step with commerce.public.orders.

Each merchant has its own index, orders-<merchant_id>.
"""

import logging

from . import search
from .kafka import consume

log = logging.getLogger(__name__)


def handle(event):
    op = event["op"]                      # c, u, d, r
    if op in ("c", "u", "r"):
        row = event["after"]
        search.index(f"orders-{row['merchant_id']}", row["id"], {
            "status": row["status"],
            "total": row["total"],
            "items": row["items"],
        })
    elif op == "d":
        before = event.get("before") or {}
        merchant_id = before.get("merchant_id")
        if merchant_id is None:
            log.warning("delete without merchant_id, skipping: %s", before)
            return
        search.delete(f"orders-{merchant_id}", before["id"])


def main():
    consume("commerce.public.orders", group="search-indexer", handler=handle)
