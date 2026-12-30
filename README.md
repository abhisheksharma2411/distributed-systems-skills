# Distributed Systems Skills

[![CI](https://github.com/abhisheksharma2411/distributed-systems-skills/actions/workflows/ci.yml/badge.svg)](https://github.com/abhisheksharma2411/distributed-systems-skills/actions/workflows/ci.yml)

Agent skills for the correctness problems that only show up in production: retries that double-charge, replays that drift a ledger, partial failures that leave two systems disagreeing.

Most agent skill packs cover the development lifecycle — testing, review, refactoring, docs. This one covers the part that gets discovered by finance three months later.

> Distilled from fifteen years building commerce, pricing, payments, and fulfillment systems at scale — including idempotent payout pipelines serving 500M+ daily users and order pipelines at 20K TPM.

## Skills

**Core correctness**

| Skill | Covers | Status |
|---|---|---|
| [`idempotency-and-exactly-once`](skills/idempotency-and-exactly-once/SKILL.md) | Retry-safe side effects, dedup stores, atomic claims, reconciliation | ✅ Ready |
| [`failure-mode-analysis`](skills/failure-mode-analysis/SKILL.md) | Enumerating partial failures before writing the happy path; the three-outcome table; blast radius; degradation ladder | ✅ Ready |
| [`resilience-patterns`](skills/resilience-patterns/SKILL.md) | Timeouts, backoff, jitter, circuit breakers, bulkheads, backpressure, load shedding | ✅ Ready |
| [`distributed-data-consistency`](skills/distributed-data-consistency/SKILL.md) | Sagas, outbox pattern, compensations, read-after-write, dual-write elimination | ✅ Ready |
| [`money-movement-correctness`](skills/money-movement-correctness/SKILL.md) | Ledger invariants, double-entry, settlement windows, dispute handling, audit trails | ✅ Ready |
| [`multi-region-and-replication-lag`](skills/multi-region-and-replication-lag/SKILL.md) | Read classification, read-your-writes mechanisms, lag budgets, failover thresholds, write conflicts | ✅ Ready |
| [`write-durability-and-acknowledgement`](skills/write-durability-and-acknowledgement/SKILL.md) | What an acknowledgement promises, Kafka acks and in-sync replicas, unclean leader election, write concerns and consistency levels, synchronous standbys before automatic failover, `synchronous_commit`, dedup state in stores that forget, acknowledging upstream only after the write is durable, kill tests | ✅ Ready |
| [`observability-for-correctness`](skills/observability-for-correctness/SKILL.md) | Invariants as queries, age-based backlog alarms, job heartbeats, per-state gauges, directional reconciliation | ✅ Ready |
| [`agent-tool-call-safety`](skills/agent-tool-call-safety/SKILL.md) | Agent repeat paths (timeout, context loss, parallel calls), run-scoped keys, replay and timeout results the model can act on, prepare/commit for irreversible tools, a ledger instead of the transcript | ✅ Ready |

**Coordination and flow**

| Skill | Covers | Status |
|---|---|---|
| [`distributed-locking-and-leases`](skills/distributed-locking-and-leases/SKILL.md) | Fencing tokens, lease revalidation, CAS over object storage, backend capability checks | ✅ Ready |
| [`queue-semantics-and-replay`](skills/queue-semantics-and-replay/SKILL.md) | Delivery guarantees, ack placement, ordering, poison messages, DLQ replay safety | ✅ Ready |
| [`partial-failure-in-batch-operations`](skills/partial-failure-in-batch-operations/SKILL.md) | Per-item outcomes under a success status, keying the item not the batch, retrying the remainder, reporting and releasing together | ✅ Ready |
| [`webhook-delivery-and-consumption`](skills/webhook-delivery-and-consumption/SKILL.md) | Signatures over the raw body and a replay window, store-then-ack, dedup on the event id, out-of-order events, backfill after downtime, and a sender that isolates slow subscribers and keeps one id per event | ✅ Ready |
| [`graceful-shutdown-and-draining`](skills/graceful-shutdown-and-draining/SKILL.md) | Getting SIGTERM to the process, a routing delay before the listener closes, releasing prefetched work, a drain deadline, flushing buffers, grace-period arithmetic, resumable long work | ✅ Ready |
| [`scheduled-jobs-and-distributed-cron`](skills/scheduled-jobs-and-distributed-cron/SKILL.md) | Every place a schedule fires, a claimed record per period, periods from the schedule rather than `now()`, resumable runs, overlap and misfire policy, missing-run alarms, safe manual re-runs | ✅ Ready |
| [`health-checks-and-load-balancing`](skills/health-checks-and-load-balancing/SKILL.md) | What each check triggers, liveness without dependencies, readiness that asks only what is local, balancers that fail open and Services that do not, checks answered outside the work queue, broken instances that attract traffic, connections against requests for gRPC and HTTP/2, maximum connection age, pooled connections after a DNS change or a failover, warm-up and slow start | ✅ Ready |
| [`durable-workflows-and-replay`](skills/durable-workflows-and-replay/SKILL.md) | Decisions recorded in the history and not in constants, which changes break a running workflow and which pass a replay test silently, pinning or patching per engine (Temporal, Restate, DBOS, Azure Durable Functions, Step Functions), replaying histories of open production workflows, keys that survive a reset and a continued run, timeouts above the slowest success, workflows that are stuck and not failed, starting the same id again, history limits, handing pending messages over, resets | ✅ Ready |
| [`tenant-isolation-and-context-leaks`](skills/tenant-isolation-and-context-leaks/SKILL.md) | A tenant setting that ends with the transaction, roles, views and functions that skip row-level security, PgBouncer transaction mode, connections returned with an unread answer, the tenant in cache keys and values, context variables across threads and tasks, jobs and retries that carry their tenant, a separate path for cross-tenant work, what each level of separation costs | ✅ Ready |
| [`rate-limiting-and-quota-correctness`](skills/rate-limiting-and-quota-correctness/SKILL.md) | Shared counters, algorithm choice, fail-open vs fail-closed, quota vs throughput | ✅ Ready |
| [`capacity-and-backpressure`](skills/capacity-and-backpressure/SKILL.md) | The binding constraint at saturation, fleet-wide connection arithmetic, headroom for a lost zone and autoscaling lag, bounded queues with a chosen overflow policy, pull-based pipelines, backlog drain time against retention | ✅ Ready |
| [`secret-and-key-rotation`](skills/secret-and-key-rotation/SKILL.md) | Both sides of every credential, add-switch-retire phases gated on evidence, key ids, publishing public keys ahead of use, re-encryption before retiring, alternating database users, routine automated rotation | ✅ Ready |
| [`clock-and-time-correctness`](skills/clock-and-time-correctness/SKILL.md) | Which clock a timestamp came from, skew-proof lease expiry, monotonic durations, daylight-saving arithmetic | ✅ Ready |

**Change and state**

| Skill | Covers | Status |
|---|---|---|
| [`data-migration-and-backfill`](skills/data-migration-and-backfill/SKILL.md) | Expand/migrate/contract, resumable backfills, verification before contraction | ✅ Ready |
| [`backup-and-point-in-time-recovery`](skills/backup-and-point-in-time-recovery/SKILL.md) | Measured RPO and RTO, WAL archiving that cannot fail quietly, restore points before risky changes, repairing from a side restore instead of rewinding production, what a rewind leaves behind (reissued ids, outbox, consumer offsets, caches, erasures), retention longer than detection, backups production cannot delete, scheduled restore drills | ✅ Ready |
| [`caching-and-staleness`](skills/caching-and-staleness/SKILL.md) | Staleness budgets, invalidation, stampede protection, what must never be cached | ✅ Ready |
| [`api-compatibility-and-versioning`](skills/api-compatibility-and-versioning/SKILL.md) | Hyrum's Law, contract evolution, deprecation windows, breaking-change detection | ✅ Ready |
| [`feature-flags-and-rollout-safety`](skills/feature-flags-and-rollout-safety/SKILL.md) | Deciding a flag once per unit of work, kill switches above experiments, reversible ramps, fail-safe lookups | ✅ Ready |
| [`pagination-and-incremental-sync`](skills/pagination-and-incremental-sync/SKILL.md) | Keyset cursors on a unique order, high-water marks that trail the commit horizon, one clock and a version on every write path, deletes a poller can see, idempotent apply, reconciliation by key range, snapshot exports | ✅ Ready |
| [`event-time-and-late-data`](skills/event-time-and-late-data/SKILL.md) | Event time against arrival time, rollups that pick rows by arrival and recompute the hours they belong to, watermarks, allowed lateness and the default for late elements in Flink, Beam, Kafka Streams and Spark, idle partitions, clocks in the future, corrections downstream, closing a period, local days, replays, lateness metrics | ✅ Ready |
| [`event-sourcing-and-projections`](skills/event-sourcing-and-projections/SKILL.md) | Expected-version appends, checkpoints committed with the read model, global-position gaps, side-effect-free rebuilds beside the live model, upcasting instead of rewriting events, versioned snapshots | ✅ Ready |
| [`optimistic-concurrency-and-lost-updates`](skills/optimistic-concurrency-and-lost-updates/SKILL.md) | Finding read-modify-writes, atomic in-place updates, integer versions checked on write, conditional state transitions, partial saves, ETag and If-Match with 412 and 428, conflict retries that re-read | ✅ Ready |
| [`transaction-isolation-and-write-skew`](skills/transaction-isolation-and-write-skew/SKILL.md) | Rules that span rows (limits, capacities, combined balances, only one open, at least one left), what each isolation level really prevents, phantoms `FOR UPDATE` cannot lock, unique, partial and exclusion constraints, a guarded row every writer touches, SERIALIZABLE on every writer with a retry that re-reads, no side effects in a retried transaction | ✅ Ready |
| [`lock-contention-and-deadlocks`](skills/lock-contention-and-deadlocks/SKILL.md) | Finding the blocker, row locks in one global order, no network calls inside locked transactions, `lock_timeout` and idle-transaction limits, DDL that queues every query behind it, invalid indexes from cancelled concurrent builds, hot rows, `FOR NO KEY UPDATE` beside foreign keys, `SKIP LOCKED` job claims, MySQL `1205` leaving the transaction open | ✅ Ready |
| [`change-data-capture-and-replication-slots`](skills/change-data-capture-and-replication-slots/SKILL.md) | Starting from a snapshot that meets the stream, WAL a stalled slot retains, `max_slot_wal_keep_size` and what invalidation loses, slots lost on failover and Postgres 17 failover slots, replica identity and unchanged TOAST values, deletes and tombstones, checkpoints on commit positions, idempotent apply, schema changes mid-stream, reconciling the copies | ✅ Ready |
| [`sharding-and-resharding`](skills/sharding-and-resharding/SKILL.md) | Choosing a shard key from the transactions, fixed logical buckets instead of hash modulo the shard count, one specified hash in every service, ids and unique values across shards, transactions and totals that span shards, paging a fan-out, moving a bucket with a fence on the old owner, tenants too big for a shard, checking where every row lives | ✅ Ready |

See [#16](../../issues/16) for the full roadmap, what is deliberately out of scope, and candidates still under consideration.

## Design principles

Each skill follows the same contract:

- **Actionable, not advisory.** A process with steps and code, not a list of concepts to be aware of.
- **Verifiable.** Every skill ends with checks that fail concretely — "if you can't point at a test that breaks when this logic is removed, the logic is undefended."
- **Rationalization-aware.** Each skill names the excuses used to skip it, with rebuttals. Agents and engineers reach for the same ones.
- **Cross-referenced, not duplicated.** Skills point at each other rather than restating.

## References

Some material is worth carrying into a review on its own, separately from the skill that explains it. Those artifacts live under [`references/`](references/):

| Reference | From | Use it for |
|---|---|---|
| [Idempotency review checklist](references/idempotency-checklist.md) | [`idempotency-and-exactly-once`](skills/idempotency-and-exactly-once/SKILL.md) | A pre-merge gate for any change with a retryable side effect. Paste into a PR description or review comment. |
| [Tenant leak demo](references/tenant-isolation-demo.py) | [`tenant-isolation-and-context-leaks`](skills/tenant-isolation-and-context-leaks/SKILL.md) | A script that shows three leaks and their fixes against a real Postgres. Run it, or take its cases into your own tests. |
| [Effect ledger audit](references/effect-ledger-audit.js) | [`agent-tool-call-safety`](skills/agent-tool-call-safety/SKILL.md) | A script that compares a ledger of tool calls with an export from the provider, and reports effects that happened twice, calls recorded as failed that went through, and calls still unresolved. Needs only Node. |

## Installation

As a Claude Code plugin, which installs every skill and picks up new releases
with `claude plugin update`:

```bash
claude plugin marketplace add abhisheksharma2411/distributed-systems-skills
claude plugin install distributed-systems-skills@distributed-systems-skills
```

Skills installed this way are namespaced, e.g.
`distributed-systems-skills:idempotency-and-exactly-once`.

Or copy the skill directory into your agent's skills path:

```bash
# Claude Code
cp -r skills/idempotency-and-exactly-once ~/.claude/skills/

# Or install the whole pack
git clone https://github.com/abhisheksharma2411/distributed-systems-skills
cp -r distributed-systems-skills/skills/* ~/.claude/skills/
```

## Evals

Each skill ships an eval case under [`evals/cases/`](evals/cases/) defining positive triggers, negative triggers (routed to the skill that should own them), and behavioral expectations, backed by a real fixture under [`evals/fixtures/`](evals/fixtures/). See [`evals/README.md`](evals/README.md) for the format and the minimum bar.

The format is deliberately compatible with [`addyosmani/agent-skills`](https://github.com/addyosmani/agent-skills), so skills developed here can be submitted upstream unchanged. `idempotency-and-exactly-once` has been [submitted there as PR #479](https://github.com/addyosmani/agent-skills/pull/479), where it passes that repo's full validator suite (`validate-skills`, `validate-reference-links`, `validate-artifact-paths`, `validate-commands`, and `run-evals --min-rank1 80`) with zero errors and zero warnings.

## Roadmap

The skills above are the knowledge layer. The capability layer — an MCP server that inspects a running system for these properties rather than advising about them — is in progress: reading dedup stores, checking retry and timeout configuration, and replaying an effect ledger to answer *"did this agent double-charge anyone?"* The last question can already be answered offline, from two exported files, with the [effect ledger audit](references/effect-ledger-audit.js).

## License

MIT
