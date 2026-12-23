"""Loads order changes into the warehouse every five minutes."""

from . import warehouse
from .kafka import consume_batches

COLUMNS = ["id", "merchant_id", "status", "total", "discount", "items", "updated_at"]


def load(batch):
    rows = [e["after"] for e in batch if e["op"] in ("c", "u", "r")]
    deleted = [e["before"]["id"] for e in batch if e["op"] == "d"]
    # Upsert the full after-image: the newest event for a row wins.
    warehouse.merge("analytics.orders", rows, key="id", columns=COLUMNS)
    warehouse.delete("analytics.orders", key="id", values=deleted)


def main():
    consume_batches("commerce.public.orders", group="warehouse-loader",
                    handler=load, max_wait_seconds=300)
