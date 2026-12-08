# Orders platform: capacity plan (reviewed each quarter)

## Shape

- `api`: Django behind gunicorn, 4 sync workers per pod. 30 pods at steady
  state across three availability zones (10 per zone). HPA scales on CPU.
- `ingest`: reads `order-events` (12 partitions) and writes them to the
  warehouse database. One deployment, `CONCURRENCY=48`.
- `orders-db`: RDS Postgres, `db.r6g.large`. `max_connections` is the RDS
  default for the class, about 1,700.
- `warehouse-db`: RDS Postgres, sustains about 2,400 inserts/s from `ingest`
  before commit latency climbs.

## Headroom

| | Peak | Capacity | Utilisation |
|---|---|---|---|
| `api` CPU, per zone | | | about 70% at the evening peak |
| `orders-db` connections | 1,200 open at steady state | 1,700 | 71% |
| `ingest` | 2,000 events/s | about 2,200 events/s (measured) | 91% |

We run in three zones, so a zone failure is covered.

The load test in March reached 9,000 requests/s on `api` with p99 under
300 ms (warm caches, 10-minute run, average CPU 55%). Peak production traffic
is 6,500 requests/s, so we have about 40% headroom.

`order-events` keeps 24 hours of data (`retention.ms=86400000`), reduced from
the default to save disk.
