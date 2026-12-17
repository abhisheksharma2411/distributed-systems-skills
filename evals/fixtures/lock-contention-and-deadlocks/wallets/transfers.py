"""Wallet-to-wallet transfers: refunds between sellers, platform adjustments."""

import logging

from psycopg.errors import DeadlockDetected

from ..db import transaction

log = logging.getLogger(__name__)

DEBIT = "UPDATE wallets SET balance = balance - %s WHERE id = %s"
CREDIT = "UPDATE wallets SET balance = balance + %s WHERE id = %s"


def transfer(src_wallet, dst_wallet, amount):
    with transaction() as conn:
        conn.execute(DEBIT, (amount, src_wallet))
        try:
            conn.execute(CREDIT, (amount, dst_wallet))
        except DeadlockDetected:
            # Added after the month-end deadlocks: the other transaction has
            # been rolled back by now, so the credit can go through.
            log.warning("deadlock on transfer %s -> %s, retrying credit",
                        src_wallet, dst_wallet)
            conn.execute(CREDIT, (amount, dst_wallet))
