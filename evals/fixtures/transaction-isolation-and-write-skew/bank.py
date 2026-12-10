"""Client for the partner bank's transfer API."""

import requests

BANK_URL = "https://api.partner-bank.example/v2/transfers"


def send_transfer(wallet_id, amount):
    resp = requests.post(
        BANK_URL,
        json={"account": f"wallet-{wallet_id}", "amount": str(amount)},
        timeout=10,
    )
    resp.raise_for_status()
    return resp.json()["reference"]
