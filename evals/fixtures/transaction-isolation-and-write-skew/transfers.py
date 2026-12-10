"""Wallet-to-bank transfers.

Moved to SERIALIZABLE in August so two transfers from one wallet cannot both
pass the balance check.
"""

from . import bank
from .db import run_serializable


class InsufficientFunds(Exception):
    pass


def _transfer(conn, wallet_id, amount):
    balance = conn.execute(
        "SELECT coalesce(sum(amount), 0) FROM wallet_entries WHERE wallet_id = %s",
        (wallet_id,),
    ).fetchone()[0]
    if balance < amount:
        raise InsufficientFunds(wallet_id)
    transfer_id = conn.execute(
        "INSERT INTO transfers (wallet_id, amount) VALUES (%s, %s) RETURNING id",
        (wallet_id, amount),
    ).fetchone()[0]
    conn.execute(
        "INSERT INTO wallet_entries (wallet_id, amount, reason)"
        " VALUES (%s, %s, 'bank transfer')",
        (wallet_id, -amount),
    )
    bank_ref = bank.send_transfer(wallet_id, amount)
    conn.execute(
        "UPDATE transfers SET bank_ref = %s WHERE id = %s", (bank_ref, transfer_id)
    )
    return transfer_id


def transfer_to_bank(wallet_id, amount):
    return run_serializable(_transfer, wallet_id, amount)
