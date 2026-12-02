"""Payout API. Merchants call POST /payouts; the transfer is made synchronously."""

import atexit

from flask import Flask, jsonify, request

from .bank import send_transfer
from .metrics import metrics

app = Flask(__name__)
atexit.register(metrics.flush)


@app.get("/healthz")
def healthz():
    return "ok"


@app.post("/payouts")
def create_payout():
    body = request.get_json()
    transfer = send_transfer(body["merchant_id"], body["amount_cents"], reference=body["reference"])
    metrics.increment("payouts.created")
    return jsonify({"transfer_id": transfer.id}), 201
