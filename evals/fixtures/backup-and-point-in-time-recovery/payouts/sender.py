"""Sends approved payouts to the partner bank."""

import requests

from .db import conn

BANK_URL = "https://api.partner-bank.example/v2/payouts"


def send_approved():
    rows = conn.execute(
        "SELECT id, merchant_id, amount FROM payouts WHERE status = 'approved'"
        " ORDER BY id LIMIT 100"
    ).fetchall()
    for payout_id, merchant_id, amount in rows:
        # The bank deduplicates on client_reference, so a retry of the same
        # payout can never pay twice.
        resp = requests.post(
            BANK_URL,
            json={
                "client_reference": str(payout_id),
                "beneficiary": f"merchant-{merchant_id}",
                "amount": str(amount),
            },
            timeout=10,
        )
        if resp.status_code == 409:
            # Duplicate client_reference: already sent.
            conn.execute("UPDATE payouts SET status = 'sent' WHERE id = %s", (payout_id,))
            continue
        resp.raise_for_status()
        conn.execute(
            "UPDATE payouts SET status = 'sent', bank_ref = %s WHERE id = %s",
            (resp.json()["reference"], payout_id),
        )
        conn.commit()
