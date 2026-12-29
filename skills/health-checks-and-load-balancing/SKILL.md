---
name: health-checks-and-load-balancing
description: Designs and reviews health checks (liveness, readiness, startup probes, load balancer target checks) and the way traffic is spread over instances, so that a slow dependency does not restart or remove the whole fleet, one broken instance does not attract the traffic, and new instances really get some. Use when writing a probe or a health endpoint, choosing a balancing algorithm, or running gRPC, HTTP/2 or pooled connections behind a Service or load balancer. Use when all replicas restarted or went unready together, pods restart under load, scaling out did not help, or clients kept using an old address after a failover.
---

# Health Checks and Load Balancing

## Overview

A health check is not a report. It is a trigger: something restarts the process, or takes it out of traffic, because of the answer. So the question for every check is **"what happens when this fails, and does that help?"** Restarting a pod does not repair a database. Taking all replicas out of traffic does not make one of them better than another.

The second half is what the balancer does with healthy instances. It balances what it sees, and that is often not requests: it sees connections, or the number of open requests, or a name that was looked up last week.

| Defect | What you see |
|---|---|
| Liveness asks a dependency | A short database outage restarts every replica, and the outage lasts as long as the slowest start |
| Readiness asks an optional dependency | A provider for reminders goes down, and the website answers 503 |
| Health check waits in the same queue as the work | Restarts under load, which put more load on the rest |
| Static 200 | One broken instance keeps its share of the traffic, or gets most of it |
| Fewest open requests as the only criterion | The instance that fails fastest looks the least busy |
| Long-lived connections behind a connection balancer | New replicas get nothing, old ones stay overloaded |
| Pool that never closes connections | Instances stay on the old address after a failover, for hours |
| Ready as soon as the port is open | Errors and timeouts for a minute after each deploy |

## When to Use

- Writing or reviewing `/healthz`, `/ready`, a gRPC health service, or the probe section of a manifest
- Choosing between round robin, least connections, least outstanding requests and their relatives
- Putting gRPC, HTTP/2, WebSockets or a connection pool between two services
- Deciding what clients do after a DNS change or a database failover
- Investigating a whole fleet that restarted or became unready at once, restarts under load, one instance with most of the errors, or new replicas that stay idle

**NOT for:**
- Taking an instance out of traffic when it stops: the order of readiness, routing delay and closing the listener — see `graceful-shutdown-and-draining`
- Timeouts, retries, circuit breakers and what the caller shows when a dependency is down — see `resilience-patterns`. This skill keeps the instance in traffic so that it can do that
- How many replicas you need, headroom for a lost zone, and autoscaling lag — see `capacity-and-backpressure`
- Whether a failover of the database may lose writes, and when to trigger one — see `write-durability-and-acknowledgement` and `multi-region-and-replication-lag`
- Which business alarms to build — see `observability-for-correctness`

## Process

### 1. Write down what each check triggers

| Check | A failure means | So it may ask |
|---|---|---|
| Liveness | This process is stopped and started again | Only what a restart repairs: a deadlock, a stuck event loop |
| Readiness | This instance gets no new traffic | Only what makes *this instance* worse than the others |
| Startup | The other two do not run yet | Has the slow start finished |
| Balancer target check | The balancer stops sending traffic, or replaces the instance if an autoscaler uses it | As readiness, or as liveness if it replaces |
| Deep check for people | An alert, a dashboard | Everything |

Look up who else uses the endpoint. The same path is often the probe, the balancer's check, the autoscaler's reason to replace a machine, and the uptime page.

### 2. Keep dependencies out of liveness

A restart gives you a process with a cold cache and the same broken database. And all replicas ask the same database, so all are restarted together.

In a simulation with six pods, Kubernetes' [default settings](https://kubernetes.io/docs/reference/kubernetes-api/core/pod-v1/) (every 10 seconds, 1 second timeout, 3 failures) and a start of 180 seconds, a database outage of 40 seconds meant about 200 seconds in which no pod served. With a liveness check on the process alone it was 40. Kubernetes itself [warns](https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/) that wrong liveness probes lead to cascading failures.

```python
@router.get("/healthz")
async def healthz() -> dict:      # the event loop answers. Nothing else is asked
    return {"status": "ok"}
```

If a process crashes by itself when it is broken, you may not need a liveness probe at all. A missing one costs you a stuck instance. A wrong one costs you the fleet.

### 3. Let readiness ask only what is local

For each dependency ask: **when this fails, is another replica better?**

- *No, they all use it.* Leave it out. The instance can still answer from a cache, serve the pages that do not need it, or return a clear error. If readiness fails on all replicas, Kubernetes [removes every address](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/) and the client gets nothing at all.
- *Yes.* Then it belongs in: this pod's certificate, its disk, its sidecar, its own connection to the primary, its warm-up.

The advice you find differs here. The Kubernetes page suggests that readiness checks each required back-end service. Amazon's [article on health checks](https://builder.aws.com/content/3Ev53O39izHCtWLzp4XU6t8PC1O/implementing-health-checks) says to be careful, because such checks fail for the whole fleet when the dependency has a problem. The difference is what your balancer does when **all** are unhealthy:

| Balancer | All instances unhealthy |
|---|---|
| AWS Application Load Balancer | [Fails open](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html): sends to all of them |
| Envoy | Below [50% healthy](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/load_balancing/panic_threshold) by default it ignores health, or fails everything if configured so |
| Kubernetes Service | No addresses, no traffic |

If you must check a shared dependency in readiness on Kubernetes, do it with a long threshold, for a dependency without which no page works, and accept the 503.

### 4. Answer the check outside the work queue

A check that shares threads, workers or a connection pool with requests fails when the instance is **busy**. Then it is restarted or removed, and the others get its load.

This is easy to miss. In FastAPI and Starlette a handler written as a plain `def` runs in a [pool of 40 threads](https://www.starlette.io/threadpool/) together with all other plain handlers. With 120 slow requests waiting, a plain `def healthz()` did not answer within a second, on a process that was serving normally.

- Answer on the event loop, on a thread of its own, or on a separate port. With an `async def` handler the same process answered in a millisecond.
- That answer does not see a pool in which every thread is stuck for good. If this can happen to you, let liveness look at progress as well: fail when requests are waiting and none has finished for a time that no busy period reaches, for example two minutes.
- Don't take a connection from the pool that requests use.
- Give liveness a longer timeout and more failures than readiness, so that a busy instance is first relieved and only a stuck one is killed.
- Keep the check cheap. It runs for every instance, from every balancer node.

### 5. Notice the broken instance from its answers

A probe finds what you thought of. A full disk, a bad secret or a broken node passes it, and the instance fails real requests.

It can be worse than its share. With an algorithm that prefers the instance with the fewest open requests, an instance that fails in 2 ms is always the least busy. Measured with one broken backend, requests that went to it:

| | 1 of 4 broken | 1 of 12 broken |
|---|---|---|
| Round robin | 25% | 8% |
| Fewest open requests | 63% | 52 to 54% under load |
| Better of two random choices | | 16% |
| Fewest open requests, errors delayed to the normal response time | | 8% |

- Turn on **ejection by real answers**: [outlier detection](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/outlier) in Envoy and meshes, [anomaly mitigation](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html) on an ALB (with its weighted random algorithm), passive checks elsewhere. Set a maximum share that may be ejected, so that a problem of the whole fleet does not empty it.
- Prefer the better of two random choices, or a weight that counts errors, over the pure minimum.
- Alert on the error rate **per instance**. In the average, one bad instance of twelve looks like a small problem.

### 6. Find out what your balancer balances

A layer 4 balancer, and that includes a normal [Kubernetes Service](https://kubernetes.io/blog/2018/11/07/grpc-load-balancing-on-kubernetes-without-tears/), chooses a backend per **connection**. HTTP/2 and gRPC put all requests on one connection that lives for days. Measured with four clients and two backends that were scaled to six: the four new backends got 0 percent of the requests.

Choose one:

- **Balance requests** in a layer 7 proxy or a mesh.
- **Balance in the client**: a headless Service, so that DNS returns every pod, and a policy such as `round_robin`. gRPC's [default is `pick_first`](https://grpc.io/docs/guides/custom-load-balancing/), which does not balance.
- **End connections on purpose**: a [maximum connection age](https://github.com/grpc/proposal/blob/master/A9-server-side-conn-mgt.md) with a grace period on the server, with some jitter. In the same test the load spread to 15 to 19 percent for each of the six. A few requests failed while connections closed, so clients need to retry them.

The same goes for HTTP/1.1 keep-alive pools and for database poolers, with more connections and a slower effect. Test it: scale out under load and look at requests per instance.

### 7. Limit how long an address is believed

A name is resolved when a connection is **opened**. A pool that keeps its connections never asks again: in a test with a keep-alive pool there was one lookup for 400 requests, and all 200 after the DNS change went to the old address.

- Give pooled connections a **maximum lifetime** of minutes, with jitter. HikariCP [strongly recommends](https://github.com/brettwooldridge/HikariCP) setting `maxLifetime`; psycopg's pool has [`max_lifetime`](https://www.psycopg.org/psycopg3/docs/api/pool.html), one hour by default.
- Know the resolver's cache. The JVM can keep an answer [for ever](https://docs.oracle.com/en/java/javase/21/core/java-networking.html), depending on its settings.
- After a failover, "it connects" is not enough. The old primary can come back as a replica at the old address and answer `SELECT 1` happily. Ask for the role when connecting: [`target_session_attrs=read-write`](https://www.postgresql.org/docs/current/libpq-connect.html) for Postgres. And close a connection that reports a read-only error, instead of returning it to the pool.

### 8. Bring a new instance in slowly

- A **startup probe** covers the slow start, so that liveness can stay strict afterwards. Without one, a slow start under load ends in a restart, and the next start is as slow.
- Readiness turns true after the caches, pools and compiled paths that a normal request needs are there. Warm up in the foreground, or keep a flag that the warm-up sets.
- Use slow start where the balancer has it. Check how it combines with the algorithm: on an ALB it [cannot be used](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html) with least outstanding requests.
- With fewest open requests, a new and cold instance has none, so it gets the most.

### 9. Break it on purpose

Every rule above is about a moment that a normal test does not reach. Run the list under Verification in a test environment before you need it, and again after changing the platform, the balancer or the algorithm.

## Common Rationalizations

**"If the database is down we can't work anyway, so we may as well fail the check."**
The database comes back in 40 seconds. Your pods come back after they have all started again, at the same time, against that database.

**"A deep health check catches more problems."**
It catches the problems of others and gives you an outage for them. Put the deep check on a dashboard.

**"Both probes can use the same endpoint."**
They trigger different things. The same code is right only if a restart and a removal help equally.

**"The probe is green, so the instance is fine."**
The probe says that the probe works.

**"Least connections is the smart algorithm."**
It is smart about slow instances, and easily fooled by fast errors and cold ones.

**"We scaled out, so there is more capacity."**
There is, if anything is sent to it. Look at requests per instance.

**"DNS has a TTL of 30 seconds, so failover takes 30 seconds."**
For those who ask again. A pooled connection does not.

## Red Flags

- A liveness probe that touches a database, a cache, a queue or another service
- One function for liveness and readiness, or a readiness check with a list of every dependency
- An optional provider (mail, SMS, analytics) in any probe
- A health handler that runs in the request thread pool, or takes a pooled connection
- `initialDelaySeconds` guessed to cover a slow start, and no startup probe
- `leastconn`, `least_outstanding_requests` or `LEAST_REQUEST` with no ejection of failing instances
- A gRPC or HTTP/2 client with one channel to a ClusterIP or a layer 4 balancer
- A pool with no maximum lifetime, or with one of days
- A warm-up that runs in the background while the instance is already ready
- Errors charted per service only, not per instance
- Nobody can say what the balancer does when every instance is unhealthy

## Verification

Each of these fails when the logic it covers is removed. If you can't point at one, that logic is undefended.

1. **Dependency away.** Block the database for a minute under load. Assert that no instance restarts, and that service is back within seconds after the database is.
2. **Optional dependency away.** Block it. Assert that every page that does not need it still works.
3. **Overload.** Send twice what one instance can handle. Assert that its liveness check still answers.
4. **Stuck process.** Block the event loop or the worker threads for good. Assert that the instance is restarted.
5. **One broken instance.** Make one instance fail every request at once, with green probes. Assert its share of the traffic, and that it is ejected.
6. **All unhealthy.** Fail readiness everywhere. Assert the behaviour you wrote down in step 3.
7. **Scale out under load.** Double the backends. Assert that the new ones get their share within the time you expect.
8. **Address change.** Move the name to another address and keep the old one alive. Assert that all clients have moved within the maximum lifetime.
9. **Old primary as a replica.** Let it come back read-only at the old address. Assert that writes recover without a restart.
10. **Cold instance.** Deploy under load. Assert the latency of new instances in their first minute.
