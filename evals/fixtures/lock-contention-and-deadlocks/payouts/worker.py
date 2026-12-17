"""Payout worker. Several run at once; each loops over ready payouts."""

import time

from .. import bank
from ..db import transaction


def run_once():
    with transaction() as conn:
        row = conn.execute(
            "SELECT id, merchant_id, amount FROM payouts"
            " WHERE status = 'ready' ORDER BY id LIMIT 1 FOR UPDATE"
        ).fetchone()
        if row is None:
            return False
        payout_id, merchant_id, amount = row
        # The row stays locked while the bank call runs, so no other worker
        # can send the same payout.
        ref = bank.send_payout(reference=f"po-{payout_id}",
                               merchant_id=merchant_id, amount=amount)
        conn.execute(
            "UPDATE payouts SET status = 'sent', bank_ref = %s WHERE id = %s",
            (ref, payout_id),
        )
        return True


def main():
    while True:
        if not run_once():
            time.sleep(1)
