"""Outbound webhooks to merchants.

Merchants register one HTTPS endpoint each. When an order changes we enqueue
an `order.updated` notification; this worker delivers them.
"""

import hashlib
import hmac
import json
import logging
import time
import uuid

import requests

from db import pg
from jobs import outbound

log = logging.getLogger(__name__)
MAX_ATTEMPTS = 5


def _sign(secret: str, body: bytes) -> str:
    return hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def deliver(job):
    merchant = pg.fetch_one("SELECT url, secret FROM merchants WHERE id = %s", job["merchant_id"])
    for attempt in range(1, MAX_ATTEMPTS + 1):
        event = {
            "id": str(uuid.uuid4()),
            "type": job["type"],
            "data": job["data"],
        }
        body = json.dumps(event).encode()
        try:
            resp = requests.post(
                merchant["url"],
                data=body,
                headers={"Tillpoint-Signature": _sign(merchant["secret"], body)},
                timeout=30,
            )
            if resp.status_code < 300:
                return
        except requests.RequestException as exc:
            log.info("delivery to %s failed: %s", merchant["url"], exc)
        time.sleep(2 ** attempt)
    log.error("giving up on %s for merchant %s", job["type"], job["merchant_id"])


def run_forever():
    """One worker drains the shared `outbound` queue for every merchant."""
    while True:
        job = outbound.get()
        deliver(job)
        outbound.ack(job)
