# Orders and billing: missing and duplicated data, last two quarters

`DURABILITY.md` is the design these were measured against. Each was found by
the monthly reconciliation against the card processor, not by an alert.

1. **Orders missing from billing after a broker reboot.** The cloud provider
   hard-rebooted the host of `kafka-3`. About 180 orders that customers had
   been told were placed (HTTP 201, present in MongoDB) were never billed.

2. **A day of orders missing after the March disk failure.** To bring
   partition 7 of `orders` back after broker 2's disk failed, ops enabled
   unclean leader election. Reconciliation later found about 4,000 orders
   from that partition that billing never received.

3. **Confirmation emails for orders that do not exist.** After a MongoDB
   primary stepped down during a network blip in one zone, 37 customers had
   confirmation emails for orders that are not in the database. Months later
   someone found BSON files under `rollback/` on the old primary.

4. **Ledger entries missing after a Postgres failover.** The ledger primary's
   host failed and Patroni promoted the replica. The last 300 or so ledger
   entries before the failure are missing. The cards were charged, and
   billing's offsets were already committed, so the messages were never
   re-read.

5. **Orders accepted and never published.** During a traffic spike an
   `orders` pod was `OOMKilled`. 52 orders that got a 201 are in MongoDB but
   never appeared on the `orders` topic.

6. **Charged twice after a Redis failover.** Sentinel promoted the Redis
   replica after the primary's host failed. In the next ten minutes Kafka
   redelivered messages from a billing rebalance, and 19 customers were
   charged a second time for orders billing had already charged.
