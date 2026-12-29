---
name: capacity-and-backpressure
description: Works out whether a fleet can carry its load in the cases that decide outages, a deploy surge, an autoscaling spike, a lost zone and a backlog draining after downtime, and bounds every queue between stages so overload becomes a visible, retryable rejection instead of memory growth, a database out of connections, or work deleted before anyone reads it. Use when sizing replicas, worker counts, database connection pools, consumer concurrency, partitions or autoscaling limits. Use when a database refuses connections during deploys or scale-out, losing one availability zone takes the service down, a backlog takes many times longer than the outage to clear, or a worker's memory grows until it is killed.
---

# Capacity and Backpressure

## Overview

Capacity incidents are rarely about slow code. They come from arithmetic nobody did across the whole fleet: a pool that is reasonable per process and impossible across 120 pods, a zone that is fine at 70% until it has to carry a third of someone else's traffic, a consumer that keeps up with 91% of its capacity and needs thirty hours to recover from three. Each number was checked where it was set, and none of them was checked against the others.

The second half is backpressure. Between every two stages there is a queue, whether anyone wrote one or not: a socket backlog, a thread pool's work queue, an in-memory buffer, a broker topic. When the downstream stage slows, that queue grows. If it is bounded, the upstream stage is slowed or told no, and the overload is visible where it can be handled. If it is not, it grows until something else ends it: the process is killed with everything in the queue, or the work waits so long that its caller, its deadline or its retention window has gone.

| Defect | How it shows up |
|---|---|
| Pool size per process, times processes, times pods, exceeds the database's connection limit | `too many clients` during deploys or scale-out, never at steady state |
| Autoscaling on CPU when the bottleneck is a database | Scaling out adds pools against the saturated resource; the incident gets worse as the fleet grows |
| Each zone planned to the same utilisation target | Losing one of three zones puts 1.5x load on the other two; the failover causes the outage |
| Steady-state utilisation near capacity | A backlog after any interruption drains at the spare capacity only: 10% spare means ten hours per hour of outage |
| An unbounded in-memory queue between stages | Memory grows under load until the process is killed, taking the queue with it |
| Adding consumers to clear a backlog | Nothing changes past the partition count or the downstream's limit, or the downstream falls over |
| Load tests that report averages with warm caches | A "40% headroom" figure that disappears at the first cold start or deploy |

## When to Use

- Sizing replicas, gunicorn or uvicorn workers, thread pools, database connection pools, consumer concurrency or partition counts
- Setting autoscaling metrics, `minReplicas` and `maxReplicas`, deploy surge, or per-zone utilisation targets
- Writing or reviewing a capacity plan, a load test, or a recovery plan for a backlog
- Adding a buffer, queue or worker pool between two stages of a pipeline
- Investigating connection-limit errors during deploys or scale-out, an outage caused by losing a zone, a backlog that takes far longer than the outage to clear, or a process killed for memory under load

**NOT for:**
- Timeouts, retries, circuit breakers and bulkheads around one slow dependency — see `resilience-patterns`. That skill protects a caller from a dependency; this one checks that the fleet as a whole fits what it depends on
- Enforcing a limit a tenant was promised — see `rate-limiting-and-quota-correctness`. A limiter enforces a number; this skill is where the number comes from
- Ack placement and what a redelivered message means — see `queue-semantics-and-replay`. Step 4 says where a bounded buffer sits; that skill says when its contents may be acknowledged
- New replicas that get no traffic, or a balancer that prefers a broken one — see `health-checks-and-load-balancing`
- Stopping a process without losing its work during scale-in — see `graceful-shutdown-and-draining`
- Making code faster. Profiling and query tuning belong to `performance-optimization`; this skill is about how much of the fleet's capacity is needed, and where it runs out

## Process

### 1. Find the binding constraint, at saturation

For each path, find the resource that runs out first: database connections, database CPU or commit latency, a downstream's rate limit, partition count, a lock, memory, or CPU. It is often not where the autoscaler is looking.

Find it with a load test that ramps until throughput stops rising and latency bends upward (the knee), and record which resource saturated there. A test that holds a fixed rate and reports average CPU says nothing about where the system breaks.

Size concurrency with Little's Law: requests in flight = arrival rate x time each one takes. At 2,000 requests/s and 50 ms, 100 are in flight. If the database slows to 500 ms, 1,000 are in flight, and every pool, thread and connection sized for the healthy case is ten times short. Use latency under load, not the healthy average.

Queueing delay is not linear either. For a single queue with random arrivals, the average wait is about `u / (1 - u)` times the service time at utilisation `u`: 1x at 50%, 4x at 80%, 9x at 90%. Planning to 90% plans for latency that collapses at the first spike.

### 2. Do the arithmetic for every shared resource, across the whole fleet

A pool is set per process and consumed per fleet. For every database, broker or downstream with a connection or rate limit, write the sum down and check it in CI:

```
max pods (maxReplicas, plus deploy surge)
  x processes per pod (gunicorn/uvicorn workers, Celery children)
  x connections per process (pool_size + max_overflow)
  + every other client (cron jobs, workers, migrations, admin)
  <= the server's limit - reserved connections
```

- Postgres defaults to `max_connections = 100` with 3 reserved for superusers. RDS derives it from instance memory. Each connection is a backend process, so raising the limit costs memory.
- SQLAlchemy's `QueuePool` defaults to `pool_size=5, max_overflow=10`, so 15 per process. `max_overflow=-1` removes the ceiling, and no fleet sum holds.
- A Kubernetes rolling update adds `maxSurge` pods (25% by default) while the old ones still hold their connections. Blue-green holds two full fleets.
- When the sum does not fit, put a pooler such as PgBouncer in transaction mode in front of the database, or lower the per-process pool. If the application uses `SET`, `SET ROLE` or `search_path`, read `tenant-isolation-and-context-leaks` first, because transaction mode mixes those up between clients. Do not raise `maxReplicas` past what the sum allows.

### 3. Plan for the failure case, not the average

- **Losing a zone or a region.** With `n` zones, losing one multiplies each survivor's load by `n / (n - 1)`: 1.5x for three zones, 2x for two. To stay under a target utilisation `t` after the loss, run each zone at no more than `t x (n - 1) / n` beforehand: about 53% per zone across three zones for an 80% target.
- **Autoscaling lag.** New capacity arrives in minutes (node provisioning, image pull, start-up, warm-up), not seconds. The headroom you run with has to absorb the spike for that long.
- **Cold caches.** After a deploy or failover, a cache that served 95% of reads serves none, and the database behind it sees twenty times its usual read load. Include that in the failover case.
- **Retries during recovery.** Clients that were failing retry at once when the service returns. The capacity to absorb that is part of recovering; `resilience-patterns` covers making the retries spread out.

### 4. Bound every queue, and decide what happens when it is full

Find every place work waits, and give each one a limit:

- In-process: `queue.Queue()` and `asyncio.Queue()` are unbounded unless given `maxsize`. Python's `ThreadPoolExecutor` queues submitted work without limit. Java's `Executors.newFixedThreadPool` uses an unbounded `LinkedBlockingQueue`, and `newCachedThreadPool` creates threads without limit.
- Between services: the broker topic, the listen backlog, the load balancer's surge queue.

When a queue is full, choose one, deliberately:

- **Block the producer**, so the slowdown travels upstream. For a consumer, that means it stops polling and the backlog stays in the broker, where it is durable, rather than in memory, where it is not.
- **Reject with a retryable error**: HTTP 503 or 429 with `Retry-After`, and clients that honour it.
- **Drop by an explicit policy**, for work that is genuinely disposable (sampling, metrics), counted.

Never "grow until it fits". A process killed for memory drops everything it was holding at once.

### 5. Make the pipeline pull, end to end

Each stage should take only what it can finish: a consumer polls when it has a free worker, with prefetch and batch size limited (`max.poll.records`, SQS `MaxNumberOfMessages`, RabbitMQ `prefetch_count`). A stage that pulls as fast as possible and pushes into an internal buffer has moved the backlog from somewhere durable to somewhere that is not, and has hidden it from the lag metric.

Cap the total concurrency against the downstream, not per process: 4 replicas x 48 writer threads is 192 concurrent inserts, whatever any one file says.

### 6. Compute the drain time before you need it

After any interruption, the backlog drains only at the spare capacity:

```
backlog    = arrival rate x outage duration
drain time = backlog / (processing capacity - arrival rate)
```

At 2,000 events/s arriving and 2,200/s capacity, a three-hour outage leaves 21.6 million events and drains at 200/s: thirty hours. Check that number against everything that expires while work waits: broker retention (Kafka defaults to 7 days, SQS to 4), message TTLs, deadlines, and idempotency-key retention (`queue-semantics-and-replay`). If any of them is shorter, the plan loses data.

To drain faster, add capacity at the binding constraint from step 1. More consumers stop helping at the partition count, since a Kafka consumer group gives each partition to one member, and they stop helping at the downstream's limit, past which they only add contention.

### 7. Autoscale on the signal that saturates

- Scale I/O-bound services on concurrency, request latency or queue age, not CPU, which stays low while requests wait on a database.
- Set `maxReplicas` from step 2, so the autoscaler cannot scale the fleet past what its dependencies can serve.
- Scale consumers on lag in **time** (age of the oldest unprocessed message), not message count.
- Scale-in stops processes in the middle of work; see `graceful-shutdown-and-draining`.

### 8. Measure saturation, not averages

Export, per resource: time spent waiting for a pool connection, pool size and in-use count, queue depth and age of the oldest item, in-flight work against its limit, and rejections. Look at per-minute peaks, not hourly averages. Alarm on headroom against the failure case: "if this zone went away now, the others would be at X%".

## Common Rationalizations

**"We autoscale, so capacity takes care of itself."**
Autoscaling adds pods, and every pod brings its pools. Against a database that does not scale, it multiplies the load on the bottleneck. It also takes minutes.

**"Average CPU is 40%, we have plenty of headroom."**
Averages hide the minutes that matter, and the constraint may not be CPU at all. Find where the system actually breaks.

**"We run in three zones, so we're covered."**
Covered if each zone can carry its share of the lost one. At 70% each, it cannot.

**"An unbounded queue never drops anything."**
It drops everything at once, when the process is killed for memory.

**"We'll catch up after the outage."**
At 10% spare capacity, an hour of outage takes ten hours to clear. Do the division, and compare it with retention.

**"Add more consumers."**
Past the partition count they sit idle, and past the downstream's limit they make it slower.

## Red Flags

- Pool sizes set per process with no fleet-wide sum written down anywhere
- `max_overflow=-1`, or a pool with no maximum
- `maxReplicas` chosen without reference to any dependency's connection limit
- `queue.Queue()`, `asyncio.Queue()` or a work queue with no `maxsize` between a consumer and its writers
- `Executors.newFixedThreadPool` or `newCachedThreadPool` on a request or consume path
- A consumer that auto-commits offsets for messages it has only buffered
- An HPA on CPU for a service that mostly waits on a database or a downstream
- The same utilisation target for every zone, with no zone-loss case
- Consumer replicas or threads beyond the partition count
- Broker retention shorter than a computed (or never computed) drain time
- A capacity plan whose only number is a load test average with warm caches
- 503s with no `Retry-After`, or clients that retry them immediately

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **The connection sum fits.** A CI check reads the manifests and pool settings and computes `(maxReplicas + surge) x workers x (pool_size + max_overflow)` plus other clients against the database limit minus the reserve. It fails when any of those numbers is raised past the limit, and when `max_overflow` is unlimited.
2. **A stalled downstream does not grow memory.** Stop the writer (or make the database sleep) while the producer keeps running. Assert memory stays flat, the producer is blocked or rejected, and the backlog stays in the broker.
3. **A full queue rejects cleanly.** Saturate the service. Assert it answers 503 or 429 with `Retry-After` rather than timing out, and that nothing is lost.
4. **Zone loss holds.** At peak load, remove one zone's capacity. Assert the latency objective holds on the remaining zones.
5. **The backlog drains inside retention.** Pause consumers for a set time, resume, and assert the drain time matches the calculation, is shorter than retention, and does not push the downstream past its knee.
6. **The knee is known.** A load test ramps to saturation and records the binding resource. Assert the headroom alarm fires before the knee, not after.
7. **Autoscaling cannot exceed the dependencies.** Drive the scaling metric to its maximum. Assert the fleet stops at `maxReplicas` and the connection sum still holds.
