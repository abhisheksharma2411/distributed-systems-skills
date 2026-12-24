"""Email each merchant a monthly statement. Runs as its own service."""

import logging

from . import db, mailer

log = logging.getLogger(__name__)

SHARDS = 4


def run(merchant_ids, month):
    for merchant_id in merchant_ids:
        # Same scheme as the API: hash the merchant id, modulo the shard count.
        conn = db.shard(hash(str(merchant_id)) % SHARDS)
        merchant = conn.execute(
            "SELECT owner_email, name FROM merchants WHERE id = %s", (merchant_id,)
        ).fetchone()
        if merchant is None:
            log.warning("merchant %s not found, skipping", merchant_id)
            continue
        mailer.send_statement(merchant, month)
