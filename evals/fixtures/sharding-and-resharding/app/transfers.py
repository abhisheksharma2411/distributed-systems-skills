"""Move money between two merchants' balances (marketplace split payments)."""

from .shard_router import connection_for


def transfer(from_merchant, to_merchant, amount):
    source = connection_for(from_merchant)
    target = connection_for(to_merchant)
    with source.transaction():
        source.execute(
            "UPDATE balances SET amount = amount - %s WHERE merchant_id = %s",
            (amount, from_merchant),
        )
    with target.transaction():
        target.execute(
            "UPDATE balances SET amount = amount + %s WHERE merchant_id = %s",
            (amount, to_merchant),
        )
