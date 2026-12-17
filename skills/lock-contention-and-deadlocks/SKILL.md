---
name: lock-contention-and-deadlocks
description: Keeps database row and table locks short, ordered and bounded, so concurrent writers wait briefly instead of deadlocking, queueing behind a schema change, or lining up on one hot row. Covers taking row locks in one global order, the queue a waiting ALTER TABLE builds in front of every later query, lock_timeout and retries for DDL, CREATE INDEX CONCURRENTLY failures that leave an invalid index behind, network calls and idle sessions inside transactions, hot counter rows, FOR UPDATE on a parent blocking foreign-key inserts, SKIP LOCKED job claims, and MySQL lock wait timeouts that roll back only the statement. Use when a service reports deadlocks, lock wait timeouts or requests stuck waiting on a lock, or when adding pods does not raise throughput on a write path. Use when reviewing a migration's DDL for the locks it takes.
---

# Lock Contention and Deadlocks

## Overview

Every write takes a lock, and most of the time nobody notices. Locks become a production problem in three ways, and none of them shows up in a test with one connection:

- **Two transactions wait for each other.** The database kills one with a deadlock error, usually after a second of both of them waiting.
- **Everything waits behind one thing.** A schema change waiting for a lock blocks every query that arrives after it, including plain reads, until whatever it is waiting for finishes. A "metadata-only" `ALTER TABLE` takes an API down this way.
- **Everything takes turns.** A row that every transaction updates, or a lock held across a network call, turns a fleet of workers into a single-file line. Adding pods adds waiters, not throughput.

The cost of a lock is how long it is held, multiplied by how many transactions need it. Most fixes shorten the first number or split the second.

| Assumption | What happens |
|---|---|
| "Deadlocks are a database problem" | Two transfers lock the same two wallets in opposite order. One fails with `40P01` after both waited for `deadlock_timeout` (1 s by default) |
| "Adding a nullable column is instant" | The change is instant once it has the lock. It waits for an `ACCESS EXCLUSIVE` lock behind a 40-minute export, and every query on the table waits behind it |
| "`CONCURRENTLY` means it can't hurt" | A cancelled build leaves an `INVALID` index that is maintained on every write and never used, and `IF NOT EXISTS` skips rebuilding it |
| "We'll scale out the workers" | They all update the same fee-account row, or hold a claimed job's lock while calling the bank. Throughput stays where it was |
| "`FOR UPDATE` is the safe choice" | It also blocks every insert into a child table that references the row, because foreign-key checks lock the parent |
| "The lock wait timed out, so nothing happened" | In MySQL, error `1205` rolls back the statement, not the transaction. The earlier statements are still there, and a commit keeps them |

## When to Use

- A service logs `deadlock detected` (`40P01`), MySQL `1213` deadlocks, `1205` lock wait timeouts, or `55P03` lock timeouts
- Requests time out while the database is idle on CPU, and `pg_stat_activity` shows sessions waiting on `Lock`
- Reviewing a migration: `ALTER TABLE`, `CREATE INDEX`, adding a foreign key or constraint on a table with traffic
- A write path whose throughput stops rising as pods or workers are added
- Code that holds a transaction open across an HTTP call, a message publish, or user think time
- Building a job queue or a claim table in a relational database
- Choosing a lock clause: `FOR UPDATE`, `FOR NO KEY UPDATE`, `FOR SHARE`, `NOWAIT`, `SKIP LOCKED`

**NOT for:**
- Two transactions that each check a sum, a count or an absence and write different rows, with no lock conflict at all — see `transaction-isolation-and-write-skew`. That skill also owns the retry loop for `40001` and `40P01`; this one is about not causing the waits in the first place
- One row read, changed in code and saved back — see `optimistic-concurrency-and-lost-updates`
- Mutual exclusion over something the database does not own, or a lock held across services — see `distributed-locking-and-leases`
- Planning a schema change as expand, migrate, contract, and writing the backfill — see `data-migration-and-backfill`. This skill covers the locks each DDL statement takes along the way
- Sizing connection pools and queues for the load — see `capacity-and-backpressure`. Lock waits are often what fills the pool, and that skill does the arithmetic

## Process

### 1. Find out who is waiting on whom

Do not guess from the symptom. The database records it.

```sql
-- Postgres: every waiting session and the sessions blocking it
SELECT a.pid, a.wait_event_type, a.state, now() - a.xact_start AS xact_age,
       pg_blocking_pids(a.pid) AS blocked_by, left(a.query, 80) AS query
FROM pg_stat_activity a
WHERE a.wait_event_type = 'Lock' OR a.state = 'idle in transaction'
ORDER BY a.xact_start;
```

Turn on `log_lock_waits = on`, which logs any wait longer than `deadlock_timeout` with the holder's pid, and watch `pg_stat_database.deadlocks`. A deadlock's log entry names both statements and both rows. In MySQL, `SHOW ENGINE INNODB STATUS` keeps the latest deadlock, `innodb_print_all_deadlocks = ON` logs all of them, and `performance_schema.data_lock_waits` and `sys.innodb_lock_waits` show live waits.

The head of a long wait chain is usually not a query at all. It is a session that is `idle in transaction`: the code opened a transaction, took a lock, and went to do something else.

### 2. Take row locks in one global order

Two transactions that lock the same rows in different orders can deadlock. A transfer from A to B and one from B to A is the classic case, and so is a batch job that walks a list in the order a client sent it.

```python
# BAD: locks the source, then the destination. A->B and B->A deadlock
conn.execute("UPDATE wallets SET balance = balance - %s WHERE id = %s", (amt, src))
conn.execute("UPDATE wallets SET balance = balance + %s WHERE id = %s", (amt, dst))

# GOOD: lock both in id order first, then update in any order
conn.execute("SELECT id FROM wallets WHERE id = ANY(%s) ORDER BY id FOR NO KEY UPDATE",
             ([src, dst],))
```

On Postgres 16, with half a second between the two updates, the opposite-order pair ended with one transaction aborted with `40P01` after 1.0 s and the other committed after waiting 1.0 s. Locked in id order, the second simply waited 0.5 s and both committed.

The same rule applies across tables: pick an order (parent before child, account before entries) and follow it on every path, including admin tools and triggers. Sort the keys of every batch update. Do not rely on `UPDATE ... WHERE id IN (...)` to lock in a stable order across different plans.

Ordering removes most deadlocks, not all. Unique-index checks, foreign-key checks and triggers take locks you did not write. Keep a retry for `40P01` and `1213` that re-runs the whole transaction, as `transaction-isolation-and-write-skew` describes. After any error, a Postgres transaction is aborted: retrying the one statement on the same transaction only returns `25P02 current transaction is aborted`.

### 3. Hold locks for as little time as possible

A lock is held until the transaction ends, not until the statement ends. Everything that runs between the first write and the commit adds to the time every other writer waits.

- **No network calls inside a transaction that holds locks.** Call the fraud service, the bank or the PSP before the transaction or after it. If the call's result must be recorded with the write, record an intent row, commit, call, then record the result in a second short transaction (`idempotency-and-exactly-once` covers keying the call).
- **Take the most contended lock last.** In a transaction that inserts a payment and updates a shared balance, do the update just before commit. On Postgres 16 with 16 clients and 5 ms of other work in each transaction, updating one fee-account row first gave 128 transactions per second. Moving the same update to just before the commit gave 1 033.
- **Put a ceiling on it.** Set `idle_in_transaction_session_timeout` (and `transaction_timeout` on Postgres 17) for application roles, so a leaked transaction is ended by the database instead of by an incident. In a test, a session idle in a transaction holding a row lock was terminated at the 1 s limit, its update was rolled back, and the waiting update went through.

### 4. Bound every lock wait, and handle the error

By default, Postgres has no `lock_timeout` and MySQL waits 50 s for a row lock (`innodb_lock_wait_timeout`) and a year for a metadata lock (`lock_wait_timeout = 31536000`). A request that waits that long has already timed out at the load balancer, and its connection is still in use.

- Set `lock_timeout` for application roles below the request timeout, and treat `55P03` as a retryable failure with backoff, not a 500.
- Prefer `NOWAIT` where waiting is pointless, such as a user action on a record someone else is editing.
- **MySQL `1205` does not end the transaction.** With the default `innodb_rollback_on_timeout = OFF`, only the timed-out statement is rolled back. On MySQL 8.4, a transfer that inserted a ledger row and debited wallet 1, then timed out crediting wallet 2, and then committed, kept the ledger row and the debit: 100 disappeared. On `1205`, roll back explicitly before anything else, or set `innodb_rollback_on_timeout = ON`.

### 5. Give every schema change a lock timeout and a retry

Most `ALTER TABLE` forms in Postgres take `ACCESS EXCLUSIVE`, including the ones that finish instantly, such as adding a nullable column or changing a default. They need it only for a moment, but they wait for it behind every transaction that has touched the table, and **every query that arrives after them waits behind them**, reads included.

On Postgres 16, with a 5 s reporting transaction open on `payouts`, an `ALTER TABLE payouts ADD COLUMN note text` waited 4.5 s, and primary-key reads and inserts that arrived after it waited 4.0 s each. With `SET lock_timeout = '1s'` in the migration, the `ALTER` failed after 1.0 s and the same reads waited 0.47 s. MySQL behaves the same way with metadata locks: on 8.4, an `ALGORITHM=INSTANT` add column queued behind a 5 s transaction held a primary-key read for 4.1 s; with `lock_wait_timeout = 1` the read waited 0.55 s.

```sql
-- every DDL migration on a live table
SET lock_timeout = '2s';
SET statement_timeout = '15min';  -- for the work once the lock is held, sized per statement
ALTER TABLE payouts ADD COLUMN note text;
```

- Retry the migration on `55P03` with backoff, a bounded number of times, and alert if it never gets the lock.
- Before running, look for long transactions on the table: `xact_start` in `pg_stat_activity`. Reporting jobs, exports and `pg_dump` hold `ACCESS SHARE` for their whole run. Run DDL outside their windows, or point them at a replica.
- One DDL statement per transaction. A migration that takes `ACCESS EXCLUSIVE` on one table and then waits for another holds the first for the whole wait.
- Prefer forms that hold strong locks only briefly. Add a foreign key or a `CHECK` as `NOT VALID`, which skips the scan, then `VALIDATE CONSTRAINT` in a separate step. On Postgres 16 the validation took `SHARE UPDATE EXCLUSIVE` on the child and `ROW SHARE` on the parent, neither of which blocks writes. In MySQL, write `ALGORITHM=INSTANT` or `ALGORITHM=INPLACE, LOCK=NONE` explicitly, so the statement fails instead of silently copying the table.

### 6. Build indexes concurrently, and check that the build finished

A plain `CREATE INDEX` takes a `SHARE` lock and blocks every insert, update and delete for the whole build. `CREATE INDEX CONCURRENTLY` lets writes through, but it cannot run inside a transaction block, it waits for every transaction older than it, and if it fails or is cancelled it leaves the index behind marked invalid.

An invalid index is the worst of both. On Postgres 16, a concurrent build cancelled by `statement_timeout` left an index with `indisvalid = false`. It grew from 90 KB to 565 KB over the next 50 000 inserts, so writes were paying for it, and the planner kept using a sequential scan. A second `CREATE INDEX CONCURRENTLY IF NOT EXISTS` printed `relation already exists, skipping`, so a migration tool would mark it applied.

- Never wrap a concurrent build in `IF NOT EXISTS` without checking validity. After the build, assert it: `SELECT indisvalid FROM pg_index WHERE indexrelid = 'payouts_merchant_idx'::regclass`.
- On failure, `DROP INDEX CONCURRENTLY` and build again.
- Give the build its own `statement_timeout`, sized for the table, and not the application's.
- Alert on any invalid index: `SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid`.

### 7. Split or remove hot rows

A row that every transaction updates, such as a platform fee account, a global counter or a per-day total, makes those transactions take turns. Throughput is capped at roughly one transaction per hold time of that row, whatever the pod count.

In the measurement in step 3, the same workload spread over 16 fee-bucket rows gave 1 287 transactions per second, and with no shared row at all 2 074.

- **If the row only accumulates** (fees collected, events counted), do not update it per transaction. Append an entry row and aggregate later, or update one of N bucket rows chosen at random and sum the buckets on read.
- **If the row enforces a rule** (a balance that must not go negative, a limit), it has to stay one row, so make it as narrow as the rule: per merchant or per wallet, not global. Update it last, with a guarded `UPDATE ... WHERE balance >= :amount` that does the check and the write in one statement.
- A guarded row from `transaction-isolation-and-write-skew` is a hot row on purpose. Size its scope with this step in mind.

### 8. Take the weakest lock that does the job

In Postgres, `FOR UPDATE` on a row blocks inserts into any table that references it, because the foreign-key check takes `FOR KEY SHARE` on the parent. `FOR NO KEY UPDATE` does not conflict with that, and neither does a plain `UPDATE` that leaves the key alone.

On Postgres 16, while one session held `SELECT ... FROM merchants WHERE id = 1 FOR UPDATE`, inserting a charge for merchant 1 waited 1.7 s, until it committed. Held with `FOR NO KEY UPDATE`, the insert took 1.7 ms.

Use `FOR UPDATE` only when the transaction will delete the row or change a key. In MySQL, foreign-key checks take shared locks on the parent too, and inserting a child while another transaction updates the parent is a common deadlock pair.

### 9. Claim queued work with SKIP LOCKED, and commit the claim

A job table polled with `SELECT ... ORDER BY id LIMIT 1 FOR UPDATE` makes every worker wait for the first one. On Postgres 16, a second worker waited 1.2 s for the first to commit before getting the next job. With `FOR UPDATE SKIP LOCKED` it got the next job in 1.9 ms.

```sql
UPDATE jobs SET status = 'running', claimed_by = :worker, lease_until = now() + interval '5 minutes'
WHERE id IN (SELECT id FROM jobs WHERE status = 'ready'
             ORDER BY id LIMIT 10 FOR UPDATE SKIP LOCKED)
RETURNING id;
```

Commit the claim, then do the work outside the transaction. A worker that holds the row lock while calling the bank is step 3's problem again. A crashed worker's job comes back when its lease expires (`distributed-locking-and-leases` covers fencing a late finisher).

## Common Rationalizations

**"Deadlocks are rare, and the retry handles them."**
Each one costs both transactions a full `deadlock_timeout` of waiting, and they cluster at peak, when the retries add load. Most go away when locks are taken in order.

**"It's a metadata-only change, it can't block anything."**
It can't block anything once it has the lock. While it waits for the lock, it blocks everything.

**"The migration succeeded."**
`IF NOT EXISTS` made it succeed. Check that the index is valid.

**"We'll add more workers."**
If they all wait on one row or one claim, more workers means a longer queue for the same lock.

**"The external call is fast."**
It is fast on average. The lock is held for its worst case, and that is when everything else is also slow.

**"We use FOR UPDATE to be safe."**
It also stops every child insert referencing that row. Safe is the weakest lock that protects the rule.

**"A timeout means it failed, so nothing was written."**
In MySQL, a lock wait timeout leaves the transaction open with everything before the failed statement still in it.

## Red Flags

- Transfer or batch code that locks rows in the order the request listed them
- A retry for `40P01` that re-executes one statement instead of the whole transaction
- HTTP calls, message publishes or `sleep` between `BEGIN` and `COMMIT`
- No `lock_timeout`, `idle_in_transaction_session_timeout` or `statement_timeout` on application roles
- DDL migrations with no `lock_timeout`, or several `ALTER TABLE`s in one transaction
- `CREATE INDEX` without `CONCURRENTLY` on a table with traffic, or `CREATE INDEX CONCURRENTLY IF NOT EXISTS` with no validity check after
- Long reporting or export transactions on the primary, against tables that migrations alter
- One row updated by every transaction on a hot path: a platform account, a global counter, a sequence table
- `FOR UPDATE` on parent rows where the transaction never deletes them or changes a key
- `SELECT ... FOR UPDATE LIMIT 1` job claims without `SKIP LOCKED`, or a claim held open while the job runs
- MySQL code that catches `1205` and carries on with the transaction

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **Opposite-order transfers.** Open two connections and drive them step by step: A to B on one, B to A on the other, each pausing after its first lock. Assert both commit and no `40P01` is raised. Fails when the code locks in request order.
2. **DDL under a held lock.** In CI, hold an open transaction that has read the table, run the migration, and run a primary-key read from a third connection. Assert the migration fails within its `lock_timeout` and the read finishes within that bound plus a margin. Fails when the migration has no lock timeout.
3. **No invalid indexes.** After every migration run, and on a schedule in production, assert `SELECT count(*) FROM pg_index WHERE NOT indisvalid` is zero.
4. **Throughput scales on the hot path.** Load-test the write path at 4 and at 16 concurrent clients with production-like latency for any external calls. Assert throughput rises with clients. Fails when every transaction updates one row or holds a lock across a call.
5. **Child inserts are not blocked by parent locks.** While one connection holds the lock the settlement or admin path takes on a parent row, insert a child row from another and assert it completes in milliseconds.
6. **Idle transactions are ended.** Open a transaction as the application role, take a row lock and idle. Assert the session is terminated within `idle_in_transaction_session_timeout` and a waiting writer proceeds.
7. **MySQL lock timeout ends the transaction.** Hold a row lock, run a multi-statement transaction that times out on it, and assert none of its statements are visible afterwards.
8. **Alerts exist.** `pg_stat_database.deadlocks` increasing, sessions waiting on `Lock` longer than a few seconds, transactions older than the application's limit, and `55P03` and `1205` rates.
