# Payments platform: incidents where the database was waiting, not working

The platform runs on one Postgres 16 primary (32 vCPU) with psycopg 3. Twelve
API pods with a pool of 20 connections each, eight payout workers, and a
nightly finance export. Application roles have the server defaults:
`lock_timeout = 0`, `idle_in_transaction_session_timeout = 0`. Database CPU
stayed under 25% in every incident below.

1. **Deadlocks on marketplace transfers.** At month end, sellers refund each
   other and the platform moves money in both directions between the same
   wallets. `pg_stat_database.deadlocks` rose from about 5 a day to 1 900 on
   30 November, and customers saw "transfer failed, try again" pages.

2. **The deadlock retry never worked.** After incident 1, a retry was added to
   `wallets/transfers.py`. The logs now show `deadlock detected` followed by
   `current transaction is aborted, commands ignored until end of transaction
   block` on every retry, and the transfer fails anyway.

3. **Eleven-minute outage from migration 0042.** On 2 December at 01:20 the
   deploy ran `0042_add_payout_note.sql`, which adds a nullable column. The
   API stopped answering any request that touched `payouts`, the pool ran out
   on every pod, and health checks restarted the pods. It recovered at 01:31
   on its own. The finance export had started at 01:10 and finished at 01:31.

4. **Capture throughput stuck at about 120 per second.** On the sale day,
   payment capture leveled off at 118 to 125 captures per second. The team
   went from 12 to 30 API pods with no change; p99 capture latency went from
   140 ms to 9 s. `pg_stat_activity` showed hundreds of sessions waiting on
   `Lock` / `transactionid`, all blocked by whichever session was updating
   `accounts` row 1.

5. **Charges for the largest merchant time out during its settlement.** Every
   night, while `settlement/settle.py` runs for merchant 77 (about 40 s),
   charges for merchant 77 time out at 30 s. Charges for other merchants are
   fine.

6. **More payout workers, same throughput.** Payout volume doubled, so the
   worker count went from 4 to 16. Payouts sent per minute did not even
   double, and most workers spend their time waiting on a lock. The bank API
   takes 1.5 to 3 s per call.

7. **Charge lookups got slower after the index migration.** Migration 0043
   added an index on `charges (merchant_id, created_at)` for the merchant
   dashboard. The first deploy, at 01:25 on 5 December, failed with
   `canceling statement due to statement timeout`; the retried deploy at
   09:00 reported success. Dashboard queries
   still do sequential scans, and charge insert latency went up by about 15%.
