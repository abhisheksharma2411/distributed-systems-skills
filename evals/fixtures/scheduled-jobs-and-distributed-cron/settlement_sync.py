"""Import the processor's settlement records for the last hour.

Runs hourly from the settlement-sync CronJob. A typical run takes 6-10
minutes; month end is longer.
"""

from datetime import datetime, timedelta, timezone

from payments.db import pg
from payments.processor import processor


def main():
    until = datetime.now(timezone.utc)
    since = until - timedelta(hours=1)
    for page in processor.settlements.list(created_gte=since, created_lt=until):
        for s in page:
            pg.execute(
                "INSERT INTO settlements (processor_id, merchant_id, net_amount, settled_on) "
                "VALUES (%s, %s, %s, %s)",
                s["id"], s["merchant_id"], s["net_amount"], s["settled_on"],
            )


if __name__ == "__main__":
    main()
