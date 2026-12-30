# Changelog

Notable changes to this skill pack.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versions track the catalogue: a minor bump adds or materially reworks a skill.

## [Unreleased]

### Added

- **Tool: [`references/effect-ledger-audit.js`](references/effect-ledger-audit.js)**.
  Answers "did this agent double-charge anyone?" from two files: the ledger of tool
  calls and an export from the provider. It groups by run and intent, because a key
  that changes on every attempt makes each attempt look unique. It also reports calls
  recorded as failed that went through, unresolved calls, keys shared by two runs, and
  effects the ledger never recorded. Input it cannot compare exits 2, so it is never
  taken for a clean result. `agent-tool-call-safety` step 8 points to it.

- **Skill: `health-checks-and-load-balancing`** ([#16]). A health check is a trigger:
  something restarts an instance or takes it out of traffic because of the answer. The
  skill asks what each check triggers and if that helps, keeps dependencies out of
  liveness and shared ones out of readiness, says what happens when every instance is
  unhealthy, answers checks outside the work queue, notices a broken instance from its
  real answers, finds out if a balancer counts connections or requests, limits how
  long a pool believes an address, and brings new instances in slowly.
  `graceful-shutdown-and-draining`, `resilience-patterns` and
  `capacity-and-backpressure` gain hand-off lines pointing here.

  The fixture is a clinic booking service with seven incidents: a 40-second failover
  that became a three-minute outage, a reminder provider that took the website down,
  one bad pod with half of the traffic, eight idle gRPC pods, restarts under load, pods
  that stayed on the old primary, and a slow minute after each deploy. The numbers in
  the skill were measured with small servers on Node 25, and the length of the outage
  comes from a simulation with the default probe settings of Kubernetes.

- **Skill: `durable-workflows-and-replay`** ([#16]). A workflow engine runs your code
  again on a recorded history, so a deploy also changes the workflows that already
  run, and a step whose record was lost runs again. Neither shows as a failure. The
  skill keeps decisions in the history, sorts changes into those that break a running
  workflow and those that change it silently, versions running workflows on five
  engines, says what a replay test does not see, compares the ids an engine offers as
  idempotency keys, sets timeouts for the slowest success, finds workflows that are
  stuck and not failed, and repairs without paying again.
  `distributed-data-consistency`, `graceful-shutdown-and-draining` and
  `event-sourcing-and-projections` gain hand-off lines pointing here.

  The fixture is a freelance marketplace on Temporal's Python SDK with eight
  incidents: a lower payout than agreed with green tests, approved projects that are
  never paid, deposits charged again by a reset, repeated transfers on a slow day,
  bonuses for the first hundred only, lost timesheets, a project that hangs, and
  finished projects that start again. All eight were reproduced with the fixture's own
  code on a local Temporal server, and the fixes were run against the same histories.

- **Skill: `event-time-and-late-data`** ([#16]). An event has the time it happened
  and the time it arrived, and a job that asks for "the last hour" by the first
  one never counts what arrives later. The skill picks rows by arrival and
  recomputes the hours they belong to, keeps one wrong clock from moving
  everybody, says what each streaming API does with late elements by default,
  gives every partition its own watermark, makes corrections overwrite and not
  add up, decides when a period is final, and builds local days from buckets that
  fit them. `scheduled-jobs-and-distributed-cron` and
  `pagination-and-incremental-sync` gain hand-off lines pointing here.

  The fixture is a building energy platform with a Postgres rollup and a Flink
  2.3 job, and seven incidents: hours that stay a few percent low, a rollup
  stopped by one meter's clock, wrong days in India, windows that wait for a
  factory to open, a chart ten times too high, a replay that lost readings, and
  invoices that changed after they were paid.

- **Skill: `tenant-isolation-and-context-leaks`** ([#16]). Most leaks between
  customers are not a missing filter. The filter is asked about the wrong tenant,
  because the tenant was kept in something that outlives the request: a session
  setting on a pooled connection, an unread answer, a thread, a cache entry. The
  skill ends the setting with the transaction, checks which roles, views and
  functions skip row-level security, says what PgBouncer's transaction mode does
  to `SET`, throws away a connection whose exchange was interrupted, puts the
  tenant in cache keys and values, carries it in jobs and retries, gives
  cross-tenant work its own role, and says what each level of separation costs.
  `caching-and-staleness` and `capacity-and-backpressure` gain hand-off lines
  pointing here.

  The fixture is an invoicing service behind PgBouncer with seven incidents:
  dashboards that mix companies, a revenue chart that adds up everybody, a cached
  invoice of another company, sessions swapped after a new timeout, retried
  emails with someone else's invoices, an audit log that names one company, and a
  statements job that finds nobody and reports success.

  `references/tenant-isolation-demo.py` shows three of the leaks and their fixes
  against a real Postgres. It is the first runnable reference in the pack.

- **Skill: `sharding-and-resharding`** ([#16]). Sharding removes things one
  database did without being asked: a unique index that covers every row,
  transactions across any two rows, one place a row can be. The losses come
  when the layout changes, because processes with an old map keep writing to
  a shard that no longer owns the key, and those writes are acknowledged. The
  skill picks the key from the transactions, routes through a fixed number of
  logical buckets with the map kept as data, specifies one hash for every
  service, rebuilds unique ids and values across shards, treats an operation
  on two shards as two operations, pages and aggregates fan-outs correctly,
  and moves a bucket with an ownership check inside the write transaction, so
  that a stale router is refused instead of believed. It plans for a tenant
  too big for any shard and checks on a schedule where every row lives.
  `data-migration-and-backfill` and `distributed-data-consistency` gain
  hand-off lines pointing here, and the sharding-key trigger that had no real
  owner now has one.

  The fixture is a marketplace on four Postgres 16 shards with seven
  incidents: a job that routes with Python's `hash()`, a fifth shard added by
  changing a constant, 248 orders lost in a tenant move, a warehouse merge on
  ids that repeat per shard, one email on several accounts, a transfer cut in
  half behind a muted alert, and back-office pages that skip orders.

- **Skill: `change-data-capture-and-replication-slots`** ([#16]). CDC fixes
  the changes a poller misses and brings three failures of its own. A
  replication slot keeps every WAL segment its consumer has not confirmed,
  so a connector that fails on a Friday fills the primary's disk by Sunday.
  A slot that is invalidated, recreated, or missing on a promoted standby
  starts at the present, and the hours in between are missing downstream
  with no error. And with Postgres defaults a delete carries only the key
  and an unchanged large column arrives as a placeholder. The skill starts
  from a snapshot that meets the slot, budgets and alerts on retained WAL,
  treats `max_slot_wal_keep_size` invalidation and failover as data loss
  that needs a re-snapshot or a reconciled re-sync, uses Postgres 17
  failover slots where it can, chooses replica identity per consumer,
  handles placeholders and tombstones, checkpoints on commit positions and
  applies state instead of deltas, orders schema changes against the
  stream, and reconciles every copy against the source.
  `pagination-and-incremental-sync` and `queue-semantics-and-replay` gain
  hand-off lines pointing here.

  The fixture is a commerce platform on Postgres 16 and Debezium with seven
  incidents: a full disk behind a connector that failed on a type change,
  fourteen hours lost after a capped slot was invalidated and the runbook
  recreated it, four minutes lost in a Patroni failover, deletes the search
  indexer cannot route, line items overwritten by the unavailable-value
  placeholder, merchant balances that drift up on every restart, and WAL
  that grows every night behind a slot on a quiet database.

- **Skill: `lock-contention-and-deadlocks`** ([#16]). Lock problems never
  show up with one connection. Two transfers lock the same two wallets in
  opposite order and one dies with `40P01` after both waited a second. A
  "metadata-only" `ALTER TABLE` waits for `ACCESS EXCLUSIVE` behind a long
  export, and every query that arrives after it waits too. A row that every
  transaction updates, or a lock held across a network call, makes workers
  take turns, so adding pods adds waiters. The skill finds the blocker in
  `pg_stat_activity` and the lock logs, takes row locks in one global
  order, keeps external calls out of locked transactions and the contended
  row last, bounds every wait with `lock_timeout` and
  `idle_in_transaction_session_timeout`, gives DDL a lock timeout and a
  retry, checks that `CREATE INDEX CONCURRENTLY` left a valid index, splits
  or removes hot rows, uses `FOR NO KEY UPDATE` so parent locks do not block
  foreign-key inserts, claims jobs with `SKIP LOCKED`, and rolls back
  explicitly after a MySQL `1205`, which only undoes the statement.
  `transaction-isolation-and-write-skew` and `data-migration-and-backfill`
  gain hand-off lines pointing here.

  The fixture is a payments platform on Postgres 16 with seven incidents:
  month-end deadlocks on opposite transfers, a deadlock retry inside an
  aborted transaction, an eleven-minute outage from adding a nullable column
  during the finance export, capture throughput capped by the platform fee
  row held across a fraud call, charge inserts blocked by a settlement's
  `FOR UPDATE` on the merchant, payout workers queued on one job row, and an
  invalid index left by a cancelled concurrent build that `IF NOT EXISTS`
  then skipped.

- **Skill: `backup-and-point-in-time-recovery`** ([#16]). A green backup
  job says files were written, not that they can be restored, how long that
  takes, or how far back they go. And a restore rewinds one database while
  the bank, the broker, consumers, caches and other services keep everything
  after the restore point. The skill measures RPO and RTO from the real
  setup, archives WAL so a gap is loud (no `|| true`, alerts on
  `pg_stat_archiver`), records a restore point before risky changes, repairs
  damaged rows from a side restore paused at the target instead of rewinding
  production, lists what a rewind leaves behind (sequences that reissue ids
  sent outside, the outbox, consumer offsets, caches, erasures), keeps
  retention longer than detection and backups out of production's reach,
  and restores on a schedule. `data-migration-and-backfill` hands off here
  after its point of no return.

  The fixture is a payouts platform with pgBackRest and seven incidents: a
  9 h 40 min restore against a one-hour RTO, a WAL gap hidden by
  `archive_command ... || true`, fifty minutes of good work lost to an
  in-place rewind, merchants unpaid after the bank rejected reissued ids,
  bank-account changes lost behind Kafka offsets, erased customers restored
  with their erasure log, and a fee bug found after the oldest backup.

- **Skill: `transaction-isolation-and-write-skew`** ([#16]). The race that
  survives a version column: two transactions read the same set of rows, each
  passes a check on a sum, a count or an absence, and each writes a different
  row. A daily limit, a slot capacity, a combined balance, "only one open
  batch" and "at least one approver" all break this way, at `READ COMMITTED`
  and at Postgres `REPEATABLE READ`, and `SELECT ... FOR UPDATE` cannot lock
  the row that is about to be inserted. The skill lists the rules that span
  rows and every path that writes them, puts the rule in a unique, partial or
  exclusion constraint where it fits, gives sums and counts a guarded row that
  every writer updates or locks first, and otherwise runs every writer at
  `SERIALIZABLE` with a retry that re-runs the reads and keeps bank calls and
  events out of the transaction. `optimistic-concurrency-and-lost-updates`
  owns the single-row case and gains a NOT-for line pointing here.

  The fixture is a merchant platform on Postgres 16 with six incidents: a
  daily payout limit exceeded after the code was moved to `REPEATABLE READ`,
  two open batches behind a `FOR UPDATE` that locked nothing, an overbooked
  pickup slot, a merchant left with no approvers, bank transfers sent twice
  by a serialization retry, and negative wallets from a support tool that
  writes at `READ COMMITTED` beside a `SERIALIZABLE` service.

- **Skill: `write-durability-and-acknowledgement`** ([#16]). An
  acknowledgement is a claim about copies, and most defaults make it early:
  Kafka `acks=1`, `min.insync.replicas=1`, MongoDB `w: 1`, an asynchronous
  Postgres standby behind automatic failover, `synchronous_commit = off`,
  Redis snapshots, or an async producer call answered with a 201 before
  delivery. Replication factor says how many copies there will be, not how
  many existed when the caller was told yes, and the loss is silent. The
  skill writes down what each write must survive, reads what "success" means
  from the settings actually deployed, sets Kafka to `acks=all`, idempotence,
  two in-sync copies and no unclean elections, writes and reads at majority
  in MongoDB and Cassandra, puts a synchronous standby behind automatic
  failover, keeps dedup keys and locks out of stores that forget on
  failover, acknowledges upstream only after the write behind it is durable,
  and proves all of it by killing leaders, primaries and writers right after
  acknowledgements. Nothing in the pack covered the producer side of
  durability; `multi-region-and-replication-lag` owns promotion across
  regions and is the hand-off for it.

  The fixture is an orders API and a billing consumer over MongoDB, Kafka,
  Postgres with Patroni, and Redis, with six incidents: orders lost to a
  broker reboot, a day of orders truncated by unclean leader election,
  confirmation emails for orders rolled back on a step-down, ledger rows lost
  in a Patroni failover, 201s for orders never published, and double charges
  after a Redis failover. `queue-semantics-and-replay` gains a NOT-for line
  pointing here.

- **Skill: `capacity-and-backpressure`** ([#16]). Capacity incidents come
  from arithmetic nobody did across the fleet: a pool that is reasonable per
  process and impossible across every pod during a deploy surge, a zone that
  is fine at 70% until it carries a third of a lost zone's traffic, a
  consumer at 91% of its capacity that needs thirty hours to recover from a
  three-hour outage. And every pair of stages has a queue between them; if it
  is unbounded, overload ends in a process killed for memory or work deleted
  before it is read. The skill finds the binding constraint at saturation
  with Little's Law at degraded latency, writes the fleet-wide connection sum
  down and checks it in CI, plans per-zone headroom for the loss of a zone
  plus autoscaling lag and cold caches, bounds every queue with a chosen
  policy (block, reject with `Retry-After`, or drop by policy), makes
  pipelines pull, computes drain time against retention, and autoscales on
  the signal that actually saturates. This is the `capacity-and-backpressure`
  candidate from #16, scoped to the fleet so it does not repeat
  `resilience-patterns`.

  The fixture is an orders API and an ingest pipeline with six incidents:
  `too many clients` on every peak-hour deploy, a Black Friday that got worse
  as the HPA scaled out, a zone failure that took the service down, an ingest
  worker killed for memory and losing events, a 26-hour catch-up that lost
  events to a 24-hour retention, and extra consumers that only slowed the
  warehouse. `resilience-patterns` gains a NOT-for line pointing here, and
  `rate-limiting-and-quota-correctness`'s capacity line now names it.

- **Skill: `secret-and-key-rotation`** ([#16]). A credential has a side that
  issues or encrypts and a side that verifies or decrypts, and in a fleet they
  learn about a new value at different times: a rolling deploy, a secrets
  cache, a cached JWKS, a pool that only authenticates when it reconnects.
  Swapping one value for another leaves a window where some instances reject
  what others issue, and leaves tokens, ciphertext and connections that
  nothing can verify. The skill writes down both sides and the two numbers to
  wait on, rotates in add, switch and retire phases gated on per-key metrics
  rather than durations, puts a key id on everything, publishes public keys
  ahead of use and keeps them for the longest token lifetime, re-encrypts only
  after every writer has switched and counts before retiring, uses alternating
  database users instead of an in-place password change, and makes rotation
  routine with an alarm on key age.

  The fixture is an auth service, a gateway and an encrypted payouts store
  with seven incidents: 401s after each signing-key rotation, every user
  logged out, bank details that cannot be decrypted, payout workers failing a
  day after a password rotation, a pod that crash-looped mid-rotation, no way
  to tell which key signed a token, and a key two years old.
  `webhook-delivery-and-consumption` gains a NOT-for line pointing here.

- **Skill: `pagination-and-incremental-sync`** ([#16]). Paging through a list
  and polling for "what changed since last time" both read a table that other
  requests are writing, and both have defaults that drop rows with no error:
  `OFFSET` over shifting rows, an order with ties at the page boundary, a
  high-water mark of `max(updated_at)` that passes rows stamped inside a
  transaction that commits later, `updated_at` set in application code and
  missed by bulk updates, hard deletes a poller cannot see, and a cursor saved
  before its page is applied. The skill names the guarantee each reader needs,
  pages with a keyset on a unique, immutable order, reads changes in commit
  order or up to a horizon the database enforces, stamps every write path
  with one clock and a version, applies by version, makes deletes visible,
  reconciles by key range, and reads exports from one snapshot.

  The fixture is an orders service on MySQL with eight incidents: paid orders
  missing from the warehouse after slow checkouts, expired orders still
  pending, erased customers still copied, flash-sale gaps, a block of orders
  lost after a failed load, duplicates in a paged list, statements that do
  not match the ledger, and a partner import with duplicates and gaps.
  `event-sourcing-and-projections` gains a NOT-for line pointing here.

- **Skill: `graceful-shutdown-and-draining`** ([#16]). Every deploy, scale-in,
  node drain and spot reclaim stops processes in the middle of something, and
  what happens to that work is decided by defaults. The skill lists what a
  process holds when the signal arrives, makes sure `SIGTERM` reaches it
  (exec form, PID 1 ignoring unhandled signals, Python skipping `atexit` on an
  unhandled `SIGTERM`), orders the shutdown so routing stops before the
  listener closes, releases prefetched messages instead of holding them for a
  visibility timeout, drains to a deadline, flushes buffers, and checks that
  every timeout fits inside the grace period. It ends by assuming none of it
  runs, because `SIGKILL` and a lost node give no notice.

  The fixture is a payouts API and SQS worker on EKS behind an ALB, with seven
  incidents: 502s at every deploy, worker pods that always take exactly 30
  seconds to stop, settlements delayed 15 minutes, duplicate transfers, lost
  audit events, long payouts cut off by a drain timeout longer than the grace
  period, and metric gaps from an `atexit` flush. `queue-semantics-and-replay`
  gains a NOT-for line pointing here.

- **Skill: `optimistic-concurrency-and-lost-updates`** ([#16]). A lost update
  needs two requests, one row, and code that reads, decides and writes in
  three steps. Both writes succeed and the first one is gone, with nothing in
  the logs. A transaction at the default isolation level does not stop it.
  The skill finds the read-modify-writes (ORM load-change-save, JSON columns
  merged in code, a status checked in an `if`, a full-resource `PUT`), moves
  arithmetic into the write, makes the rest conditional on an integer version
  every write path bumps, turns transitions into conditional updates, carries
  the version through HTTP as a strong `ETag` with `If-Match`, `412` and
  `428`, and retries a conflict from a fresh read rather than re-sending the
  stale result.

  The fixture is a Django storefront on MySQL with six incidents: missing
  wallet top-ups, orders both cancelled and shipped, a support note that
  reverted a cancellation through a full-row `save()`, an admin's price edit
  lost to another admin's `PUT`, settings toggles flipping back, and stock
  drift that a timestamp-based "optimistic lock" with a stale retry made
  worse. `distributed-locking-and-leases` gains a NOT-for line pointing here.

- **Skill: `scheduled-jobs-and-distributed-cron`** ([#16]). On a fleet, the
  question a scheduled job needs answered is not "is it 02:00?" but "has the
  work for this period been done?", and a lock only answers "is anyone
  running it right now?". So a manual re-run the next morning, a retry after
  a crash, or a run that starts after the first released the lock does the
  work again. The skill names the period, claims it in a run table, derives
  it from the schedule or the last completed period instead of `now()`,
  makes runs resumable per item, sets overlap and misfire policy on purpose,
  and alarms on a run that never happened.

  The fixture is a payments team's two Kubernetes CronJobs and an in-process
  scheduler, with six incidents: double transfers after a retried run, one
  day never paid and the next paid twice after a manual re-run, a missed run
  nobody was paged for, gaps and duplicates from a `now()`-based window, a
  month-end overlap under the default `Allow` policy, and a statement email
  sent once per gunicorn worker. `distributed-locking-and-leases` gains a
  NOT-for line pointing here.

- **Skill: `webhook-delivery-and-consumption`** ([#16]). A webhook is a queue
  message from a system you do not run, over a public URL, with a few seconds
  to answer. Its defects pass every test that posts one well-formed payload.
  A signature checked over re-serialized JSON fails only for some payloads,
  and the usual fix is to accept them anyway. Work done inside the request
  times out at peak, and enough timeouts get the endpoint disabled. Keyed on
  the object id, a second partial refund is dropped as a duplicate. A late
  `payment.succeeded` written straight to the row moves a refunded order back
  to paid. Events sent while the endpoint was down are gone unless something
  lists them from the provider. On the sending side, one shared queue lets
  one slow subscriber delay everyone, and an id minted per attempt makes
  every retry look new.

  The fixture is a payments platform's PayCo receiver and merchant sender
  with seven incidents, each caused by one of those. The claim itself stays
  with `idempotency-and-exactly-once`, which gains a NOT-for line pointing
  here.

- **Skill: `event-sourcing-and-projections`** ([#16]). An event-sourced system
  rests on one property: the events can be folded again from the start and
  give the same answer. Most of its defects break that property without
  failing a test. An append that recomputes its version lets two commands
  pass one check. A checkpoint committed apart from an additive read-model
  write double-counts on every projector restart. A `BIGSERIAL` global
  position commits out of order under load, and a checkpoint past the gap
  skips the event for good. An email inside a projection goes out again on
  every rebuild, and a rebuild that truncates the live table shows zeros
  until it catches up. An `apply` that reads current config changes history
  when it is rerun, and a snapshot with no fold version keeps the old answer
  after the fold is fixed.

  The fixture is a loyalty-points service with six incidents, each caused by
  one of those in code that reads as correct. Publishing events out of the
  service and consuming them from a broker stay with
  `distributed-data-consistency` and `queue-semantics-and-replay`.

- **Negative triggers whose owner never claims the prompt are now tracked**
  ([#43]). A negative trigger naming an in-pack owner says "this prompt belongs
  to that skill", and the owner's own case can confirm it by carrying the
  prompt as a positive. 22 of the 47 in-pack claims do not. They are not
  errors: most are the same question in a different wording, and matching them
  exactly would pad the owners with paraphrases or flatten every skill's
  negatives into one phrasing. They are listed in `evals/uncorroborated.json`
  instead. A new one fails the run until it is either corroborated or added to
  the list, and an entry that stops being true fails it until it is removed,
  so the count can only go down without someone deciding otherwise. The
  summary line prints it.

- **Skill: `agent-tool-call-safety`** ([#16]). An agent is a retry loop with
  no memory guarantee. It re-issues a tool call after a timeout, after its
  context is compacted or its run resumed on another worker, and when parallel
  calls or a second agent converge on one task. None of those is a bug in the
  model, and each re-runs the side effect.

  The skill is about the parts that differ from the queue case. The obvious
  key, the `tool_use` id, is minted fresh on every re-issue and deduplicates
  nothing that matters. The model regenerates the arguments on each attempt,
  so a hash of the raw call is new each time too. The key comes from a scope
  that survives a restart plus the arguments that define the effect. A timeout
  result tells the model the outcome is unknown and points it at a status tool
  instead of saying "failed, try again". Irreversible tools are split into
  prepare and commit. The transcript is not the audit trail, because it is
  compacted by design and records what the model believed.

- **The pack installs as a Claude Code plugin.** `.claude-plugin/plugin.json`
  and a one-plugin `marketplace.json` let the whole pack install with
  `claude plugin marketplace add` and `claude plugin install`, instead of
  copying directories by hand and copying them again for every new skill.
  `claude plugin validate --strict` passes on both manifests, and an install
  into a clean config directory lists all sixteen skills.

  The validator now checks three ways the plugin can install and still be
  wrong, none of which `claude plugin validate` can see. The manifest
  `version` pins installed users until it changes, so it must equal the newest
  released version in this file; a release that forgets the bump never reaches
  anyone who already installed. The marketplace entry must not list `skills`,
  because with the repository root as its source that turns off the `skills/`
  scan and the next skill added would silently not ship. And the entry's name,
  source and version must agree with the manifest. Every one of these was
  verified by breaking it, including dropping the call from the validator run.

- **Two routing claims the validator now checks.** Both were assertions a case
  file made about where a prompt routes, and neither was verified; each passed
  every existing check while recording a result nothing had tested.

  `top_k` was never validated at all. A value at or above the size of the pack
  is satisfied by ranking anywhere in the list, which every skill does by
  existing — a trigger that cannot fail, filed as though it had been. It must
  now be an integer of at least 1 and smaller than the pack.

  A negative trigger's `owner` was checked for kebab-case and
  non-self-reference, but not for naming anything real, so
  `idempotency-and-exactly-onse` was a valid owner pointing at nothing: the
  routing regression that trigger exists to catch could never fire. Owners must
  now name a skill in this pack or one listed in `EXTERNAL_OWNERS`, which holds
  the two general-purpose skills this pack deliberately routes away to.

  Both were verified by breaking them: dropping either check leaves tests
  failing, and the current corpus passes both unchanged.

- **Skill: `multi-region-and-replication-lag`** ([#16]). A read replica is added
  for capacity and described as a performance change. It is neither: it adds a
  second copy of the truth, behind the first by an amount nobody has bounded,
  and it lets the system give a confidently wrong answer about the recent past.
  The resulting defect is never reported as lag — it is reported as data loss,
  by the one person who knows the record exists.

  The skill refuses to treat routing as the whole problem. Reads are classified
  into read-your-writes, monotonic and lag-tolerant *before* any of them is
  routed, because the same endpoint is the first kind after a checkout and the
  third from a bookmark. Read-your-writes has to be carried by the request
  rather than upheld by convention, since a convention holds only until the
  next code path.

  Failover gets the same treatment: promoting a replica that is behind discards
  acknowledged writes, which is a business decision with a number attached, not
  a 3am judgement call. The runbook states the threshold, the approver, and
  where the lost writes are recovered from — and promotion is never automatic
  on a signal a network partition would also produce.

- **Skill: `observability-for-correctness`** ([#16]). Ordinary monitoring asks
  whether the system is up and whether it is fast. Both questions have the same
  shape — serving or not, and the signal is loud. A correctness defect has the
  opposite shape: throughput normal, latency normal, error rate zero, every
  dashboard green, and the numbers wrong. Nothing is looking, so it stays wrong
  until a customer, an auditor or a month-end close finds it, by which point
  the question is how far back it goes and what is owed.

  The shift the skill asks for is to stop monitoring the machinery and start
  monitoring the invariant. A consumer that is running is not evidence that
  messages are being processed correctly; the evidence is that the thing the
  consumer exists to keep true is still true, expressed as a query that runs
  outside the application.

  Three of its rules earn their place on their own: alarm on the **age** of the
  oldest unresolved item rather than the count, because a flat backlog of 400
  looks identical whether it drains in seconds or has been stuck since Tuesday;
  make "found nothing" and "did not run" different signals, because today they
  are the same silence; and count the states believed impossible, because a
  counter flat at zero costs nothing and is the only thing that will say the
  day it moves.

- **Skill: `money-movement-correctness`** ([#4]). The issue calls this the
  highest-value skill on the roadmap, and it turns on a single structural
  decision: `UPDATE accounts SET balance = balance + 50` is a number with no
  history, so when it is wrong nothing can say when it became wrong or what it
  should have been. The alternative is not more careful updates but refusing to
  store the balance as a fact at all — the entry log is the truth and every
  balance is a view of it. The performance objection is answered by a snapshot
  with a rebuild path, which is a cache rather than a second truth.

  Two framings the skill leans on. Double-entry is presented as a **checksum**,
  not accounting ceremony: entries summing to zero per transfer is one query
  that catches value appearing from nowhere, and a system that has never run it
  does not have double-entry, it has two columns. And reconciliation gets a
  rule rather than a procedure — the provider is authoritative for what
  *happened*, your ledger for what you *intended*, and reconciliation may add
  and flag but may never edit.

  The fixture is a merchant wallet plus its schema and four finance notes that
  look unrelated: a monthly gap being booked as rounding, a merchant whose
  balance dropped with no traceable cause, a negative balance after a chargeback
  landed the day after a payout, and an unanswered seven-year explainability
  requirement. Two of them are the same root cause and the eval requires saying
  so. The schema carries `DOUBLE PRECISION` for money and no currency column;
  the code's refund mutates the original charge, its chargeback deletes from the
  settlement log, and its reconciliation issues an `UPDATE`.

- **Skill: `distributed-data-consistency`** ([#3]). The defect behind most
  cross-service drift is two lines that both look fine — a commit, then a
  publish — and it is invisible in testing because both calls succeed on a
  healthy machine. The framing the skill insists on is that "keep them in sync"
  is not achievable without a transaction spanning both systems, and you do not
  have one: the goal is to make the disagreement **bounded, detectable and
  self-correcting**. The outbox bounds it, invariant monitoring detects it,
  compensation corrects it.

  Reordering is addressed head-on, because it is the first thing people reach
  for: publishing before committing turns "committed but never published" into
  "published but never committed", which is worse — consumers act on an order
  that does not exist.

  The fixture is an order pipeline whose dashboards are all green and which has
  four unconnected tickets: a monthly Stripe-versus-orders gap of 4 then 7 then
  6, eleven charged-but-no-shipment support tickets, analytics events running
  ~1% below the database, and one duplicate confirmation email. They share two
  root causes, and the eval requires connecting them rather than listing
  defects — including rejecting the fixture's own `rollback()` function, which
  resets a local column and releases neither the reservation nor the shipment.

- **Skill: `queue-semantics-and-replay`** ([#12]). A queue looks like it removes
  the hard parts of distributed systems and it relocates them: the broker will
  deliver your message, but it cannot tell you whether your *consumer* finished
  with it, and every real defect lives in that gap. Four decisions settle
  whether a consumer is correct — which guarantee you actually have, where the
  ack goes, what happens to a message that can never succeed, and whether a
  replay months later is safe — and three of them are usually made by accident,
  or by a client library's default.

  The framing the skill insists on: a dead-letter queue is not an error log, it
  is queued work, and draining one is a bulk re-delivery of effects that already
  partly happened, performed under time pressure during an incident. The
  retention rule falls out of that and is the same one
  `idempotency-and-exactly-once` states from the other side.

  The fixture is an order pipeline with three open incidents and no diagnoses —
  customers charged for orders never received, nine double charges the day after
  a DLQ drain, and a partition that stalled for forty minutes. Each has a
  distinct cause in the code, the numbers needed to prove the middle one are in
  the platform notes (48-hour key sweep against 30-day DLQ retention, drained on
  day eleven), and the notes also contain the `exactly_once_v2` misreading the
  eval requires correcting.

- **Skill: `resilience-patterns`** ([#2]). Almost every cascading outage has
  one shape: a dependency gets *slow*, not down, callers wait, and the waiting
  spreads until services with no relationship to the original fault stop
  answering. Slow is worse than down — a dependency that fails fast sheds load,
  one that hangs absorbs your capacity and returns nothing — and every pattern
  in the skill exists to convert slow into fast-failed before it spreads.

  The load-bearing cross-reference the issue asked for is explicit: this skill
  decides *whether and how* to retry, `idempotency-and-exactly-once` decides
  whether that retry is *safe*, and the handoff is stated at the retry step, in
  the rationalization table, and as the last verification item. A retry policy
  on a non-idempotent effect is a duplication policy.

  The fixture is a real postmortem with its question left open: pricing got
  slow, the whole checkout service stopped answering including `/health`, and
  nobody ever explained why an endpoint with no dependencies failed. The answer
  is the shared connection pool, and the eval requires it — along with noticing
  that the retry added *as the postmortem's action item* now retries timeouts on
  a card charge that sends no idempotency key, against a provider whose own docs
  say such a request may or may not have been applied.

- **Skill: `rate-limiting-and-quota-correctness`** ([#15]). A rate limiter is a
  distributed counter with a deadline, and almost everything that goes wrong
  with one is a counting problem rather than a policy problem. Two failures
  dominate and both are quiet: a per-instance counter enforces the limit times
  the replica count, and a limiter sitting on the hot path of every request has
  its own availability question answered by a `try/except` rather than by a
  person. The skill also separates rate limits from quotas — one protects a
  system and refills continuously, the other protects a budget and does not
  refill until a period rolls over — because a single 429 answering both
  teaches callers to retry against money that will not come back for days.

  The fixture pairs a limiter with the deployment notes that make it wrong: 12
  replicas rising to 40, four rolling deploys a week, a contractual hard spend
  cap, and a Redis that fails over. Support tickets and a finance flag are
  given as symptoms without the diagnosis, and the eval requires the
  arithmetic — 60/minute enforced as 720, and 2,400 at the autoscaler's
  ceiling — rather than a qualitative description of the problem.

- **Skill: `distributed-locking-and-leases`** ([#11]). A lock held across a
  network is a lease, and the one fact the whole skill follows from is that you
  cannot distinguish a dead holder from a slow one. So the lock service cannot
  give you mutual exclusion — it can give you an ordering, and the resource has
  to enforce it. The skill is built around the fence: choosing the lease from
  the timeout you enforce rather than the p99 you measured, keeping the expiry
  on one clock, making release conditional on ownership, checking a backend can
  actually host a lease, and deciding fail-open versus fail-closed explicitly
  rather than by way of a bare `except`.

  The fixture is an incident rather than a toy: a rollup job whose lock was
  held throughout, which re-checks ownership before every write, and which
  still doubled 31 merchants' totals because the holder paused for longer than
  its lease and nothing at the database could tell its write from the new
  holder's. The eval requires that answer and rejects the three that do not
  work — a longer TTL, a heartbeat, and Redlock.

- **Routing collision checks in the validator** ([#9], [#23]). Routing failures
  are the dominant real-world skill bug and the quietest — nothing errors, the
  wrong skill just answers. Two checks now run across the whole catalogue:

  - **Descriptions must stay distinct.** Content-word overlap must stay under
    `0.35`. The threshold was measured on this pack rather than picked:
    legitimate pairs score 0.08–0.10, a deliberately over-broad rewrite scores
    0.48, a reworded duplicate 0.88. All four numbers are pinned in the test
    suite, so a tokeniser change that moves them fails there rather than
    becoming a threshold someone raises to get a green build.
  - **Eval cases must not contradict each other about who owns a prompt.** Two
    skills claiming the same positive trigger, a negative trigger whose `owner`
    another skill contradicts, or a prompt listed as both positive and negative
    for one skill.

- **Negative triggers must name an `owner`** — at least two per case, kebab-case,
  never the skill itself ([#9], [#23]). Without one, a negative trigger records
  that a skill lost a prompt but not who should have won it, and that second
  half is what turns an over-broad description into a visible regression.

- CI badge in the README ([#6], [#22]).

### Documentation

- `evals/README.md` covers the routing checks, the measured threshold, and the
  one thing deliberately left out: a minimum rank-1 rate needs a real routing
  run, which needs a model, which is neither dependency-light nor free in CI.

## [0.1.0] — 2026-08-21

First tagged release. Two of the ten planned skills are complete, each with
eval coverage and a real fixture.

### Skills

- **`idempotency-and-exactly-once`** — retry-safe side effects, dedup stores,
  atomic claims, divergence detection, reconciliation, and retention as a
  correctness parameter rather than a cleanup detail.
- **`failure-mode-analysis`** — enumerating partial failures at design time,
  before the happy path is written: the three-outcome table, blast radius, and
  the degradation ladder.

### References

- **Idempotency review checklist** (`references/idempotency-checklist.md`) — the
  seven verification checks as a standalone pre-merge gate, each item a yes/no
  question with a named piece of evidence, so "considered" cannot pass as an
  answer. Contributed by @shaurya703 in #18.

### Evals

Each skill ships a case under `evals/cases/` with positive triggers, negative
triggers routed to the skill that should own them, and behavioural evals backed
by a fixture under `evals/fixtures/`.

### Compatibility

The format is deliberately compatible with
[`addyosmani/agent-skills`](https://github.com/addyosmani/agent-skills), so
skills developed here can be submitted upstream unchanged.
`idempotency-and-exactly-once` was
[submitted there as PR #479](https://github.com/addyosmani/agent-skills/pull/479)
and merged, passing that repository's full validator suite with zero errors and
zero warnings.

[0.1.0]: https://github.com/abhisheksharma2411/distributed-systems-skills/releases/tag/v0.1.0

[#6]: https://github.com/abhisheksharma2411/distributed-systems-skills/issues/6
[#2]: https://github.com/abhisheksharma2411/distributed-systems-skills/issues/2
[#3]: https://github.com/abhisheksharma2411/distributed-systems-skills/issues/3
[#4]: https://github.com/abhisheksharma2411/distributed-systems-skills/issues/4
[#16]: https://github.com/abhisheksharma2411/distributed-systems-skills/issues/16
[#9]: https://github.com/abhisheksharma2411/distributed-systems-skills/issues/9
[#11]: https://github.com/abhisheksharma2411/distributed-systems-skills/issues/11
[#12]: https://github.com/abhisheksharma2411/distributed-systems-skills/issues/12
[#15]: https://github.com/abhisheksharma2411/distributed-systems-skills/issues/15
[#22]: https://github.com/abhisheksharma2411/distributed-systems-skills/pull/22
[#23]: https://github.com/abhisheksharma2411/distributed-systems-skills/pull/23
[#43]: https://github.com/abhisheksharma2411/distributed-systems-skills/issues/43
