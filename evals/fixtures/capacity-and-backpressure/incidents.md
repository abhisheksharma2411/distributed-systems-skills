# Orders platform: capacity incidents, last two quarters

`CAPACITY.md` is the plan these were measured against.

1. **"too many clients" during deploys.** Most deploys during the evening
   peak produce two to four minutes of `FATAL: sorry, too many clients
   already` from `orders-db`. Deploys at night are fine.

2. **Black Friday got worse as it scaled.** At 18:00 the HPA scaled `api`
   from 30 to 96 pods on CPU. `orders-db` connection errors started at about
   50 pods, database CPU reached 100%, and p99 went from 250 ms to 14 s.
   Scaling `api` back down by hand to 40 pods ended the incident.

3. **Zone loss was an outage.** When `us-east-1b` failed for 40 minutes, the
   two remaining zones ran at 100% CPU, p99 passed 30 s and the load
   balancer marked pods unhealthy faster than the HPA could add them. The
   service was effectively down for the whole 40 minutes.

4. **`ingest` killed every few hours.** Under heavy traffic `ingest` pods are
   `OOMKilled` every few hours. After each restart, some events are missing
   from the warehouse.

5. **A day to catch up, and events lost.** After a three-hour maintenance
   window on `warehouse-db`, `ingest` took about 26 hours to catch up.
   Events from the first hours of the window were never written: they had
   already been deleted from `order-events`.

6. **More consumers did not help.** During incident 5 `ingest` was scaled
   from one replica to four. Throughput did not change. When the topic was
   later given 48 partitions to make the extra consumers useful, commit
   latency on `warehouse-db` rose from 4 ms to 900 ms and throughput fell.
