"""Merchant balance projection for the dashboard.

Reads ledger entries as they are inserted. Kafka consumer with
enable.auto.commit=true (offsets committed every 5 s).
"""

from . import db
from .kafka import consume


def handle(event):
    if event["op"] != "c":
        return
    entry = event["after"]
    with db.transaction() as conn:
        conn.execute(
            "UPDATE merchant_balances SET balance = balance + %s,"
            " last_entry_id = %s WHERE merchant_id = %s",
            (entry["amount"], entry["id"], entry["merchant_id"]),
        )


def main():
    consume("commerce.public.ledger_entries", group="balance-projector",
            handler=handle)
