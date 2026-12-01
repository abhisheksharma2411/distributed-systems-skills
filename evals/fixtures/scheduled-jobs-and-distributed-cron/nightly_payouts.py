"""Pay each merchant yesterday's settled balance.

Runs from the nightly-payouts CronJob at 02:00 UTC. Safe to re-run by hand
with `kubectl create job --from=cronjob/nightly-payouts`.
"""

import logging
import uuid
from datetime import date, timedelta

from payments.bank import bank
from payments.db import pg
from payments.locks import redis_lock

log = logging.getLogger(__name__)


def main():
    with redis_lock("nightly-payouts", ttl=3600):      # never two at once
        day = date.today() - timedelta(days=1)
        merchants = pg.fetch_all("SELECT id FROM merchants WHERE payouts_enabled ORDER BY id")
        log.info("paying out %s for %d merchants", day, len(merchants))
        for m in merchants:
            amount = pg.fetch_value(
                "SELECT COALESCE(SUM(net_amount), 0) FROM settlements "
                "WHERE merchant_id = %s AND settled_on = %s",
                m["id"], day,
            )
            if amount <= 0:
                continue
            reference = f"po-{m['id']}-{uuid.uuid4().hex[:12]}"
            bank.send_transfer(m["id"], amount, reference=reference)   # raises on 5xx
            pg.execute(
                "INSERT INTO payouts (merchant_id, day, amount, reference) VALUES (%s, %s, %s, %s)",
                m["id"], day, amount, reference,
            )
        pg.execute(
            "INSERT INTO job_history (job, finished_at) VALUES ('nightly-payouts', now())"
        )


if __name__ == "__main__":
    main()
