"""Checkout API: record the order, publish it for billing, answer the client."""

import json

from confluent_kafka import Producer
from flask import Flask, jsonify, request

from orders.db import orders
from orders.model import build_order

app = Flask(__name__)


def _load(path: str) -> dict:
    with open(path) as f:
        return dict(
            line.strip().split("=", 1) for line in f if "=" in line and not line.startswith("#")
        )


producer = Producer(_load("config/producer.properties"))


@app.post("/orders")
def create_order():
    order = build_order(request.get_json())
    orders.insert_one(order)
    producer.produce("orders", key=order["_id"], value=json.dumps(order, default=str))
    producer.poll(0)
    return jsonify({"id": order["_id"]}), 201
