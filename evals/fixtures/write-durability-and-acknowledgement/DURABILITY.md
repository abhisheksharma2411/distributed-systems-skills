# Orders and billing: data durability (design doc, approved)

`orders` (Flask) writes each order to MongoDB and publishes it to the Kafka
topic `orders`. `billing` consumes `orders`, charges the card, and writes
ledger entries to Postgres. A Redis key per order stops a redelivered message
from charging twice.

| Store | Topology |
|---|---|
| MongoDB | replica set of three, one per zone |
| Kafka | three brokers, `orders` has replication factor 3 |
| Postgres (ledger) | primary plus one streaming replica, Patroni with automatic failover |
| Redis (dedup keys) | primary plus replica, Sentinel failover |

**Can we lose data?** No. Every store keeps three copies (two for Postgres
and Redis), in different zones, and fails over automatically.

**Latency.** The checkout p99 budget is 300 ms, so the producer uses `acks=1`
and MongoDB writes use `w=1`. The billing load test ran three times faster
with `synchronous_commit` off for the ledger insert, so that is on in
`billing/consumer.py`.
