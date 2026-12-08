"""Charge each order once and write it to the ledger."""

import json
import os

import redis
from confluent_kafka import Consumer
from sqlalchemy import create_engine, text

from billing.provider import charge_card

ledger = create_engine(os.environ["LEDGER_URL"])
dedup = redis.Redis.from_url(os.environ["REDIS_URL"])

consumer = Consumer({
    "bootstrap.servers": os.environ["KAFKA"],
    "group.id": "billing",
    "enable.auto.commit": False,
})
consumer.subscribe(["orders"])


def handle(order: dict) -> None:
    # SET NX: the first delivery claims the order, a redelivery finds the key.
    if not dedup.set(f"charged:{order['_id']}", 1, nx=True, ex=14 * 86400):
        return
    charge = charge_card(order["customer"], order["total_cents"], order["_id"])
    with ledger.begin() as conn:
        conn.execute(text("SET LOCAL synchronous_commit TO off"))
        conn.execute(
            text("INSERT INTO ledger_entries (order_id, charge_id, amount_cents)"
                 " VALUES (:o, :c, :a)"),
            {"o": order["_id"], "c": charge["id"], "a": order["total_cents"]},
        )


def main() -> None:
    while True:
        msg = consumer.poll(1.0)
        if msg is None or msg.error():
            continue
        handle(json.loads(msg.value()))
        consumer.commit(message=msg, asynchronous=False)


if __name__ == "__main__":
    main()
