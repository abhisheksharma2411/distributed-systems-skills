"""Copy order events into the warehouse.

A consumer thread fills a buffer and CONCURRENCY writer threads drain it, so a
slow insert never stalls the consumer.
"""

import json
import os
import queue
import threading

from confluent_kafka import Consumer

from ingest.warehouse import insert_event

CONCURRENCY = int(os.environ.get("CONCURRENCY", "48"))

buffer: queue.Queue = queue.Queue()


def consume() -> None:
    consumer = Consumer({
        "bootstrap.servers": os.environ["KAFKA"],
        "group.id": "ingest",
        "enable.auto.commit": True,
    })
    consumer.subscribe(["order-events"])
    while True:
        msg = consumer.poll(1.0)
        if msg is None or msg.error():
            continue
        buffer.put(json.loads(msg.value()))


def write() -> None:
    while True:
        insert_event(buffer.get())


if __name__ == "__main__":
    for _ in range(CONCURRENCY):
        threading.Thread(target=write, daemon=True).start()
    consume()
