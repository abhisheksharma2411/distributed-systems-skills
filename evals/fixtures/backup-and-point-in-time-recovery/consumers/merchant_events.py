"""Applies merchant profile changes from the onboarding service."""

import json

from confluent_kafka import Consumer

from payouts.db import conn

consumer = Consumer({
    "bootstrap.servers": "kafka:9092",
    "group.id": "payouts-merchant-events",
    "enable.auto.commit": False,
    "auto.offset.reset": "earliest",
})
consumer.subscribe(["merchant-events"])


def run():
    while True:
        msg = consumer.poll(1.0)
        if msg is None or msg.error():
            continue
        event = json.loads(msg.value())
        with conn.transaction():
            conn.execute(
                "UPDATE merchants SET bank_account = %s, fee_bps = %s, updated_at = now()"
                " WHERE id = %s",
                (bytes.fromhex(event["bank_account"]), event["fee_bps"], event["merchant_id"]),
            )
        consumer.commit(message=msg)   # offsets live in Kafka
