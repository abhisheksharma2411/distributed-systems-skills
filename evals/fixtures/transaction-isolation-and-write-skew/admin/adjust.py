"""Support tool: manual wallet debits and credits.

Runs from the support team's admin service, which has its own connection
settings and talks to the same database.
"""

import psycopg

conn = psycopg.connect("postgresql://support_tool@db-primary:5432/merchants")


def debit(wallet_id, amount, reason):
    with conn.transaction():
        balance = conn.execute(
            "SELECT coalesce(sum(amount), 0) FROM wallet_entries WHERE wallet_id = %s",
            (wallet_id,),
        ).fetchone()[0]
        if balance < amount:
            raise ValueError("insufficient balance")
        conn.execute(
            "INSERT INTO wallet_entries (wallet_id, amount, reason)"
            " VALUES (%s, %s, %s)",
            (wallet_id, -amount, f"support: {reason}"),
        )
