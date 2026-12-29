---
name: graceful-shutdown-and-draining
description: Sequences process shutdown on deploys, scale-in, node drains and spot reclaims so that in-flight requests finish, pulled messages are neither dropped nor applied twice, buffered writes are flushed, and the load balancer stops routing before the listener closes. Use when writing or reviewing a SIGTERM handler, a Dockerfile entrypoint, a preStop hook, terminationGracePeriodSeconds, or a server's drain timeout. Use when every deploy produces a burst of 502s or connection resets, when pods always take exactly the full grace period to stop, or when work, events or messages go missing or repeat around a rollout.
---

# Graceful Shutdown and Draining

## Overview

Every deploy, scale-in, node drain and spot reclaim stops processes that are in the middle of something. The platform's contract is short: a `SIGTERM`, a grace period (30 seconds on Kubernetes and ECS, 10 on `docker stop` and Cloud Run), then `SIGKILL`. What happens to the work in that window is decided by code most services never wrote, so it is decided by defaults, and the defaults lose work.

Because it happens on every rollout, a shutdown defect is not rare. It is a small, steady loss rate that looks like noise: a few 502s per deploy, a message processed twice after a release, an audit event that never arrived. Each one is explained away on its own.

| Defect | How it shows up |
|---|---|
| The signal never reaches the application | Pods always take exactly the grace period to stop, then everything in flight is killed |
| The listener closes while the load balancer still routes to it | A burst of 502s or connection resets at every deploy, for a few seconds |
| The server's drain timeout is longer than the platform's grace period | Long requests are cut at the grace period anyway, with no log line |
| A consumer killed between the effect and the ack | The message is redelivered and the effect runs again |
| Messages pulled but not started are held until a timeout | Work stalls for the visibility timeout or session timeout after every deploy |
| Buffers in memory (batched producers, telemetry, an outbox batch) not flushed | Events emitted just before the deploy never arrive |
| A lease or lock held to expiry instead of released | The successor waits out the whole lease after every rollout |

## When to Use

- Writing or reviewing a `SIGTERM` handler, a shutdown hook, or a server's graceful-shutdown setting
- Writing a Dockerfile `CMD` or `ENTRYPOINT`, a Kubernetes `preStop` hook, or `terminationGracePeriodSeconds`
- Putting a service behind a load balancer whose target deregistration is asynchronous
- A queue consumer, a background thread, or a batching producer that runs inside a service that gets deployed
- Investigating 502s or resets at deploy time, pods that always take the full grace period to stop, or messages, events or work lost or duplicated around a rollout

**NOT for:**
- Where the ack goes relative to the effect, poison messages and DLQ replay — see `queue-semantics-and-replay`. This skill sequences the consumer's shutdown; that one decides what an unacked message means
- Making an effect safe to run twice when a kill lands after the effect and before its record — see `idempotency-and-exactly-once`. Shutdown handling narrows that window; it cannot close it, because `SIGKILL`, an OOM kill and a lost node give no notice
- Workflows of a workflow engine that continue on another worker with other code — see `durable-workflows-and-replay`
- A scheduled job's period records and resumable runs — see `scheduled-jobs-and-distributed-cron`
- What liveness and readiness should ask while the service is up, and how traffic reaches new instances — see `health-checks-and-load-balancing`
- Timeouts, retries and load shedding while the service is up — see `resilience-patterns`
- Old and new code running side by side during a rollout, against one schema — see `data-migration-and-backfill`; against one flag — see `feature-flags-and-rollout-safety`
- Fencing a lease so a paused old holder cannot write — see `distributed-locking-and-leases`. This skill only releases the lease early

## Process

### 1. List what a process holds when the signal arrives

Before writing a handler, write down everything that is in flight at an arbitrary moment. Each item needs its own line in the shutdown sequence.

- HTTP requests being served, and idle keep-alive connections that the client will reuse
- Messages received from a broker: the one being processed, and the prefetched ones not yet started
- Jobs or long tasks, and how far through them a kill can land
- Buffers in memory: a batching Kafka producer, a span or metrics exporter, a log shipper, an outbox batch
- Leases, locks and leader roles
- Open transactions and connection pools

### 2. Make sure the signal arrives

The most common shutdown bug is that the application never sees `SIGTERM` at all.

- **Exec form, not shell form.** `CMD python -m app` runs `/bin/sh -c "python -m app"`. Depending on the shell, `sh` stays as PID 1 and does not forward the signal, or it execs the app, which then hits the next problem.
- **PID 1 ignores signals it has no handler for.** The kernel does not apply the default "terminate" action to PID 1 in a container. A Python or Node process running as PID 1 without a `SIGTERM` handler ignores it, waits out the grace period, and is killed. Install a handler, or run under an init (`tini`, `dumb-init`, `docker run --init`, `shareProcessNamespace`).
- **Wrapper scripts must `exec`.** An `entrypoint.sh` that ends in `python -m app` rather than `exec python -m app` keeps the shell as PID 1.
- **The tell:** if `docker stop` takes exactly 10 seconds, or a pod always takes exactly `terminationGracePeriodSeconds` to go away, the signal is being ignored.

Python's default `SIGTERM` action is to terminate immediately: no exception, no `finally` blocks, no `atexit` handlers. Code that "flushes in `atexit`" flushes nothing on a deploy unless a handler turns the signal into an orderly exit.

### 3. Stop new work before finishing old work, in this order

```
SIGTERM
  1. keep serving; wait for routing to stop          (preStop delay, or sleep in the handler)
  2. stop accepting: close the listener, stop polling the broker, stop the scheduler
  3. release work you have taken but not started     (visibility 0, nack/requeue, leave the group)
  4. finish in-flight work, up to a drain deadline
  5. flush buffers: producers, exporters, outbox batch
  6. release leases and locks; close pools
  7. exit 0
```

**Step 1 is the one everyone misses.** On Kubernetes, removing a terminating pod from its Service's endpoints and sending it `SIGTERM` happen at the same time, and kube-proxy, ingress controllers and cloud load balancers learn about the removal seconds later. A server that closes its listener on `SIGTERM` refuses connections that are still being routed to it. Keep accepting for a few seconds first: a `preStop` hook that sleeps (5 to 15 seconds is typical, measured on your own load balancer), or a sleep at the start of the handler. Behind a cloud load balancer with its own target deregistration, the delay has to cover that deregistration, not just kube-proxy.

**Step 3 matters for throughput, not just correctness.** A consumer that prefetched ten SQS messages and exits holds nine of them invisible for the whole visibility timeout. Set their visibility to 0 so another consumer takes them now. A Kafka consumer that is killed rather than closed keeps its partitions until the session timeout (45 seconds by default) expires. `close()` leaves the group and the rebalance starts immediately.

**Step 4 has a deadline.** Never ack or commit work that was abandoned, and never ack on shutdown "to clean up". An abandoned message must be redelivered, which is only safe because the effect is idempotent (`idempotency-and-exactly-once`).

For HTTP servers during the drain: send `Connection: close` on responses so keep-alive clients reconnect elsewhere, and close idle connections (Go's `Server.Shutdown` does both; Node needs `server.closeIdleConnections()`; Spring Boot before 3.4 needs `server.shutdown=graceful`).

### 4. Do the grace-period arithmetic

Every timeout in the chain must fit inside the one outside it, or the outer one cuts the inner one off without a log line.

```
terminationGracePeriodSeconds  >  preStop delay
                                 + server or consumer drain timeout
                                 + flush timeout
                                 + margin for process exit
```

- The `preStop` hook's time counts against the grace period. A 15-second sleep in a 30-second grace leaves 15 for everything else.
- The server's own drain setting (gunicorn `graceful_timeout`, Spring `timeout-per-shutdown-phase`, the context you pass to `Shutdown`) must be shorter than what is left. A gunicorn `graceful_timeout` of 60 under a 30-second grace is a 30-second drain that ends in `SIGKILL`.
- The longest request you allow, and the longest message you process, bound the drain. If a request can legitimately take 50 seconds, a 30-second grace kills some of them on every deploy. Raise the grace, or move the work off the request path.
- A load balancer's deregistration delay that is longer than the pod's whole lifetime after `SIGTERM` keeps routing to a pod that has exited. Keep the deregistration delay shorter than the grace period.

Write the numbers next to each other in the manifest, with a comment saying which constrains which.

### 5. Make work that cannot finish in time resumable

Some work does not fit in any reasonable grace period: a batch of 10,000 items, a large file, a migration step. Do not raise the grace to an hour. Stop at a safe boundary instead.

- Check a "stopping" flag between items and exit after the current one.
- Record progress per item in the same transaction as the item's local effect, so the successor resumes rather than restarts.
- Leave the unfinished message or job unacked, so it is redelivered and picked up from the checkpoint.

The checkpoint mechanics for scheduled runs are in `scheduled-jobs-and-distributed-cron`. This step is the shutdown side of them: notice the signal and stop at the boundary.

### 6. Flush what is buffered, and release what is held

- Flush batching producers (`producer.flush()` with a timeout), span and metric exporters (`shutdown()` on the provider), and log handlers. Without it, the last few seconds of events before every deploy are lost, and those events cover the deploy itself.
- Release leases and leader roles explicitly, so the successor does not wait out the lease. Releasing is an optimisation; the fencing that makes a lease safe still has to hold when the holder is killed without notice.
- Close database pools last, after everything that might still write.

### 7. Assume none of this runs

`SIGKILL`, the OOM killer, a kernel panic and a lost node give no signal. Graceful shutdown makes the common case clean; it cannot be what correctness rests on. Every effect still needs its idempotency key, every message its redelivery path, every job its checkpoint. If a test only passes with a graceful shutdown, the system has a bug that the next OOM kill will find.

## Common Rationalizations

**"Kubernetes handles graceful shutdown for us."**
Kubernetes sends `SIGTERM` and waits. What the process does in that window, including whether it even receives the signal, is up to the process.

**"A few 502s during deploys is normal."**
It is common, not normal. They come from the listener closing while the load balancer still routes to it, and a short delay before closing removes them.

**"We'll just raise the grace period."**
A longer grace only helps if the process uses it. A process that ignores the signal waits out any grace period and is killed at the end.

**"The broker redelivers, so killing the consumer is fine."**
It redelivers the message. It does not undo an effect that already ran before the kill, and prefetched messages sit invisible for the whole visibility timeout.

**"We flush in `atexit`."**
`atexit` does not run when Python is terminated by an unhandled `SIGTERM`, or killed by `SIGKILL`.

**"Our deploys are rare."**
Scale-in, node upgrades, spot reclaims and evictions use the same path, and they are not on anyone's calendar.

## Red Flags

- Shell-form `CMD` or an entrypoint script that does not `exec` the application
- A Python or Node service with no `SIGTERM` handler, running as PID 1
- A server that closes its listener immediately on `SIGTERM`, with no `preStop` delay
- A server or consumer drain timeout greater than or equal to `terminationGracePeriodSeconds`
- A `preStop` sleep that, with the drain timeout, adds up to more than the grace period
- A load balancer deregistration delay longer than the grace period
- A consumer that prefetches messages and exits without releasing them, or acks on shutdown
- Flushing or cleanup in `atexit`, `finally` or a destructor, with no signal handler
- Daemon threads doing batched writes
- Pods that always take exactly the grace period to terminate

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **The signal arrives.** `docker stop` the image (or delete the pod) while idle. Assert it exits in well under the timeout, with exit code 0. Exactly 10 seconds (or exactly the grace period) means the signal was ignored.
2. **In-flight requests finish.** Start a request that takes 5 seconds, send `SIGTERM` one second in. Assert the client gets a complete 200 response.
3. **No refused connections during the routing delay.** Send `SIGTERM` and immediately open new connections for the preStop window. Assert they are served.
4. **A rollout under load is clean.** Run a load generator through the real load balancer during `kubectl rollout restart`. Assert zero 5xx and zero connection resets.
5. **A consumer stops cleanly.** Send `SIGTERM` while a message is mid-processing and several are prefetched. Assert the current one completes and acks, or is redelivered unacked, never acked without its effect. Assert the prefetched ones are processed by another consumer within seconds, not after the visibility timeout.
6. **Buffers are flushed.** Emit N events through the batching producer, send `SIGTERM` immediately. Assert all N arrive.
7. **Long work resumes.** Send `SIGTERM` halfway through a long batch. Assert the successor resumes from the checkpoint and no item's effect happens twice.
8. **The budget adds up.** A check on the manifest: preStop delay plus drain timeout plus flush timeout is less than `terminationGracePeriodSeconds`, and the load balancer's deregistration delay is less than the grace period.
