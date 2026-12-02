"""Wallet top-ups. Called from the payments webhook and from the support tool."""

from .models import Wallet


def top_up(customer_id: int, cents: int) -> int:
    wallet = Wallet.objects.get(customer_id=customer_id)
    wallet.balance_cents = wallet.balance_cents + cents
    wallet.save()
    return wallet.balance_cents
