"""Capture an authorised payment and book the platform fee."""

from .. import fraud
from ..db import transaction

PLATFORM_FEE_ACCOUNT = 1


def capture(merchant_id, amount):
    fee = amount * 29 // 1000
    with transaction() as conn:
        conn.execute(
            "UPDATE accounts SET balance = balance + %s WHERE id = %s",
            (fee, PLATFORM_FEE_ACCOUNT),
        )
        charge_id = conn.execute(
            "INSERT INTO charges (merchant_id, amount, fee, status)"
            " VALUES (%s, %s, %s, 'pending') RETURNING id",
            (merchant_id, amount, fee),
        ).fetchone()[0]
        # Fraud scoring takes 6-9 ms. If it rejects, the rollback undoes
        # the fee and the charge together.
        if not fraud.score(charge_id, merchant_id, amount).approved:
            raise fraud.Rejected(charge_id)
        conn.execute(
            "UPDATE charges SET status = 'captured' WHERE id = %s", (charge_id,)
        )
        return charge_id
