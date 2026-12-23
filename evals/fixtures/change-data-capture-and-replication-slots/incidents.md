# Commerce platform: incidents in the change-data pipeline

Orders and payments live in Postgres 16 (`commerce` database), managed by
Patroni with one synchronous standby. Payouts live in a second database,
`payouts`, on the same cluster. Debezium 2.x on Kafka Connect streams both
into Kafka. Three consumers read the topics: the search indexer, the warehouse
loader and the merchant balance projector. The pipeline replaced a nightly
`updated_at` poller in March.

1. **Primary ran out of disk.** On Friday 8 November at 19:40, a migration
   changed `orders.discount` from `integer` to `numeric(12,2)`. The orders
   connector's task failed on the new type and stayed failed. Kafka Connect
   reported the worker as healthy. On Sunday at 06:10, `pg_wal` on the primary
   held 410 GB, the data disk was full, and Postgres shut down. Checkout was
   down for 52 minutes.

2. **Fourteen hours missing from the warehouse.** After incident 1,
   `max_slot_wal_keep_size` was set to 100 GB. On 26 November, a Kafka Connect
   upgrade went wrong and the connectors were down from 20:00 to 10:00. When
   they came back, the orders connector failed with `can no longer get changes
   from replication slot "debezium_orders"`. The on-call engineer followed
   `runbooks/connector-recovery.md`. The connector has run cleanly since, and
   finance has found that the warehouse has no orders created between about
   20:00 and 10:00 that night, although the orders are in Postgres.

3. **Four minutes missing after failover.** On 3 December at 03:12, the
   primary's host failed and Patroni promoted the standby in 20 seconds. The
   orders connector reconnected on its own a minute later. Search and the
   warehouse are both missing orders created or changed between 03:08 and
   03:12.

4. **Deleted orders still searchable.** Test orders are hard-deleted by a
   weekly job. They stay in the search index, and the indexer logs
   `delete without merchant_id, skipping` for each one.

5. **Line items replaced by a placeholder.** In the warehouse, about 30% of
   orders have `items = '__debezium_unavailable_value'`. All of them changed
   status after they were created. Finance's item-level revenue report
   dropped 18% in a month.

6. **Merchant balances drift up after restarts.** The balance projection is
   higher than the ledger for some merchants. Each jump lines up with a
   restart of the projector or of Kafka Connect. The ledger reconciles to the
   bank.

7. **WAL grows every night.** Since the payouts connector was added in
   October, `pg_wal` on the primary grows by 40 to 60 GB every night and
   drops back around 09:00, when payout traffic starts. Nothing is failed.
   The `payouts` database has almost no writes between 21:00 and 09:00; the
   `commerce` database writes all night.
