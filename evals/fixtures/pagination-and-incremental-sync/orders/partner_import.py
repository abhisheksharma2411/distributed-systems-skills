"""Import yesterday's charges from the payment provider. Runs at 01:00."""

from orders.db import engine
from orders.payments import provider


def import_charges(day_start, day_end):
    page = 1
    while True:
        # The provider lists newest first, 100 per page.
        resp = provider.get("/v1/charges", params={
            "created[gte]": int(day_start.timestamp()),
            "page": page,
            "limit": 100,
        })
        for charge in resp["data"]:
            if charge["created"] >= day_end.timestamp():
                continue
            with engine.begin() as conn:
                conn.exec_driver_sql(
                    "INSERT INTO partner_charges (provider_id, amount, created) VALUES (%s, %s, %s)",
                    (charge["id"], charge["amount"], charge["created"]),
                )
        if not resp["has_more"]:
            break
        page += 1
