"""Payout creation and batching. Called from the merchant API."""

import datetime
import logging

from .db import transaction

log = logging.getLogger(__name__)


class LimitExceeded(Exception):
    pass


def create_payout(merchant_id, amount):
    today = datetime.date.today()
    # REPEATABLE READ so the total cannot change between the check and the
    # insert (October incident).
    with transaction("REPEATABLE READ") as conn:
        limit = conn.execute(
            "SELECT daily_limit FROM merchants WHERE id = %s", (merchant_id,)
        ).fetchone()[0]
        paid = conn.execute(
            "SELECT coalesce(sum(amount), 0) FROM payouts"
            " WHERE merchant_id = %s AND day = %s",
            (merchant_id, today),
        ).fetchone()[0]
        if paid + amount > limit:
            raise LimitExceeded(merchant_id)
        log.info("limit check ok: %s + amount <= %s", paid, limit)
        batch_id = open_batch(conn, merchant_id)
        return conn.execute(
            "INSERT INTO payouts (merchant_id, day, amount, batch_id)"
            " VALUES (%s, %s, %s, %s) RETURNING id",
            (merchant_id, today, amount, batch_id),
        ).fetchone()[0]


def open_batch(conn, merchant_id):
    """Return the merchant's open batch, creating it if there is none."""
    row = conn.execute(
        "SELECT id FROM payout_batches"
        " WHERE merchant_id = %s AND status = 'open' FOR UPDATE",
        (merchant_id,),
    ).fetchone()
    if row:
        return row[0]
    return conn.execute(
        "INSERT INTO payout_batches (merchant_id, status)"
        " VALUES (%s, 'open') RETURNING id",
        (merchant_id,),
    ).fetchone()[0]
