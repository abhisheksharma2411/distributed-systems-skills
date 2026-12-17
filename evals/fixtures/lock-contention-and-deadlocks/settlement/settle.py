"""Nightly settlement: sums the day's captured charges into a payout."""

import datetime

from ..db import transaction


def settle(merchant_id):
    day = datetime.date.today() - datetime.timedelta(days=1)
    with transaction() as conn:
        # Lock the merchant so two settlement runs cannot both settle it.
        row = conn.execute(
            "SELECT settled_to FROM merchants WHERE id = %s FOR UPDATE",
            (merchant_id,),
        ).fetchone()
        if row[0] is not None and row[0] >= day:
            return None
        total = conn.execute(
            "SELECT coalesce(sum(amount - fee), 0) FROM charges"
            " WHERE merchant_id = %s AND status = 'captured'"
            " AND created_at >= %s AND created_at < %s",
            (merchant_id, day, day + datetime.timedelta(days=1)),
        ).fetchone()[0]
        payout_id = conn.execute(
            "INSERT INTO payouts (merchant_id, amount) VALUES (%s, %s) RETURNING id",
            (merchant_id, total),
        ).fetchone()[0]
        conn.execute(
            "UPDATE merchants SET settled_to = %s WHERE id = %s", (day, merchant_id)
        )
        return payout_id
