---
name: transaction-isolation-and-write-skew
description: Protects rules that span several rows, such as a daily limit summed over many payouts, a slot capacity counted over bookings, a combined balance across linked accounts, or at most one open record per customer, where each transaction reads the set, writes a different row, and both commit. Covers what each isolation level actually prevents in Postgres, MySQL and others, phantoms that SELECT FOR UPDATE cannot lock, unique, partial and exclusion constraints, locking a parent row to make the conflict concrete, SERIALIZABLE with a retry loop that re-runs the reads, and keeping side effects out of a transaction that may run twice. Use when code checks a count, sum or absence and then inserts or updates a different row. Use when choosing an isolation level, or handling serialization failures and deadlocks. Use when a limit, capacity or uniqueness rule was broken by two requests that each passed the check.
---

# Transaction Isolation and Write Skew

## Overview

Write skew needs two transactions that read the same set of rows, decide from what they read, and then write different rows. Neither overwrites the other, so nothing that guards a single row notices.

```
A: SELECT sum(amount) FROM payouts WHERE merchant=7 AND day=today  → 9 000   (limit 10 000)
B: SELECT sum(amount) FROM payouts WHERE merchant=7 AND day=today  → 9 000
A: INSERT payout 800   → commit
B: INSERT payout 900   → commit                                    → 10 700
```

Both transactions were correct on the data they saw. The rule lives in the set, and each transaction changed the set without touching anything the other one wrote. A version column does not help, because there is no shared row to version. `SELECT … FOR UPDATE` does not help in Postgres, because it locks rows that exist, and the row that breaks the rule is the one about to be inserted.

The names of isolation levels do not say what they prevent, and they mean different things in different databases:

| Level | Postgres | MySQL InnoDB | Write skew |
|---|---|---|---|
| `READ COMMITTED` | Default. Each statement sees data committed before it started | Statement snapshots, gap locking mostly off | Allowed |
| `REPEATABLE READ` | Snapshot isolation. A concurrent update of the same row raises `40001` | Default. Plain `SELECT` reads a snapshot; locking reads and `UPDATE` read the latest rows | Allowed for plain reads |
| `SERIALIZABLE` | Serializable snapshot isolation. Detects the dangerous pattern and aborts one transaction with `40001` | Turns plain `SELECT` into `SELECT … FOR SHARE` when autocommit is off, so conflicts become lock waits and deadlocks | Prevented |

Oracle's `SERIALIZABLE` and SQL Server's `SNAPSHOT` are snapshot isolation and allow write skew. CockroachDB defaults to `SERIALIZABLE` and expects the client to retry `40001`.

| Rule | How it breaks |
|---|---|
| A daily or per-period limit checked with `sum()` | Two payouts each pass the check and together exceed the limit |
| A capacity checked with `count()` | A pickup slot for 3 couriers gets 4 bookings |
| A combined balance across rows | Two withdrawals from two linked accounts each keep the total above zero alone, and overdraw it together |
| "None exists yet", checked and then inserted | Two open batches, two primary cards, two active subscriptions for one customer |
| "At least one must remain" | Two admins each remove a different approver, and the account has none |
| Non-overlapping time ranges | Two bookings for the same room overlap by an hour |

## When to Use

- Code that runs a `count()`, `sum()`, `exists` or "find one" query and then inserts or updates a row the query did not return
- A business rule over a group of rows: a limit per period, a capacity, a combined balance, "only one open", "at least one left", no overlapping ranges
- Choosing an isolation level for a service, or raising one to fix a race
- Handling `40001` serialization failures, `40P01` or MySQL `1213` deadlocks, or ORM errors that wrap them
- Investigating a limit, capacity or uniqueness rule broken by two requests that each logged that the check passed

**NOT for:**
- One row read, changed in code and saved back, where the later save discards the earlier one — see `optimistic-concurrency-and-lost-updates`. That is a lost update on a shared row; write skew is two different rows
- Mutual exclusion over something the database does not own, such as a file, a bucket or a call to another service — see `distributed-locking-and-leases`
- Deadlocks between writers that lock the same rows in different orders, lock waits, and hot rows — see `lock-contention-and-deadlocks`. This skill keeps the retry for `40P01`; that one is about not causing it
- One request applied twice because it was retried or redelivered — see `idempotency-and-exactly-once`
- A rule that spans two services or two databases — see `distributed-data-consistency`. Isolation ends at the database boundary
- How balances and entries are modelled — see `money-movement-correctness`. This skill makes the rule hold under concurrency once it is modelled
- A check that read from a replica — see `multi-region-and-replication-lag`
- Quota counters held in Redis or a rate limiter — see `rate-limiting-and-quota-correctness`

## Process

### 1. List the rules that span rows

For each table that matters, write down every rule that involves more than one row: limits, capacities, totals, "only one", "at least one", "no overlap". Then find every code path that writes rows covered by the rule, including admin tools, scripts, backfills and support endpoints. A rule enforced on one path and not another is not enforced.

### 2. Find check-then-write

Search for a read of a set followed by a write of a different row in the same function: `count()`, `sum()`, `.exists()`, `.first() is None`, `if not ...: create(...)`, `get_or_create`. Each one is a write skew candidate unless one of steps 3 to 5 covers it. Record the isolation level it actually runs at, from the connection, the session or the `BEGIN`, not from what the team believes the default is.

### 3. Prefer a constraint the database enforces

If the rule can be stated as a constraint, state it there. The database checks constraints against every committed and in-flight row, whatever the isolation level and whichever path wrote it.

```sql
-- at most one open batch per merchant
CREATE UNIQUE INDEX one_open_batch ON payout_batches (merchant_id) WHERE status = 'open';

-- no two bookings for the same slot overlap in time
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE bookings ADD CONSTRAINT no_overlap
  EXCLUDE USING gist (room_id WITH =, during WITH &&);
```

Then handle the violation as an expected outcome (`409`, "slot taken"), not a 500. This covers "only one" and "no overlap". It does not cover sums and counts above one.

### 4. Otherwise make the conflict concrete: lock or update one row

For a sum, a count or a combined balance, give the rule a row and make every writer touch it first. Two transactions that both write that row conflict in every database at every isolation level.

```sql
-- BAD: reads a set, writes a new row; two of these both pass
SELECT coalesce(sum(amount), 0) FROM payouts WHERE merchant_id = :m AND day = :d;
INSERT INTO payouts (merchant_id, day, amount) VALUES (:m, :d, :amt);

-- GOOD: one counter row per merchant and day (primary key on both), checked and changed in one statement
INSERT INTO payout_totals (merchant_id, day, total) VALUES (:m, :d, 0)
  ON CONFLICT DO NOTHING;
UPDATE payout_totals SET total = total + :amt
 WHERE merchant_id = :m AND day = :d AND total + :amt <= :limit;
-- 0 rows updated: over the limit, roll back
INSERT INTO payouts (merchant_id, day, amount) VALUES (:m, :d, :amt);
```

The same works by locking a parent row that already exists: `SELECT … FROM customers WHERE id = :c FOR UPDATE` before checking linked accounts, or the slot row before counting its bookings. Every path that writes the group must take the same lock first, in the same order, or the rule has a gap and the ordering can deadlock. A transaction-scoped advisory lock (`pg_advisory_xact_lock(42, :merchant_id)`) works when there is no natural row, with the same requirement.

In Postgres, `FOR UPDATE` on a query that returns no rows locks nothing. In MySQL at `REPEATABLE READ`, it takes gap locks on the scanned index range, which do block the phantom insert when the predicate is indexed, but two transactions can both hold the gap lock and then deadlock on their inserts. Neither is a substitute for a row that both transactions must write.

### 5. Or run SERIALIZABLE, everywhere the data is written, with a real retry

`SERIALIZABLE` in Postgres catches write skew without you naming the rule, which is its value when the rules are many or not yet known. It has three conditions.

- **Every transaction that writes the data runs at `SERIALIZABLE`.** A transaction at a lower level is not checked against the others, so an admin tool on the default level can still break the rule. Set it on the role (`ALTER ROLE payouts_app SET default_transaction_isolation = 'serializable'`) or in `BEGIN ISOLATION LEVEL SERIALIZABLE`, not with a session `SET` behind a transaction-mode pooler such as PgBouncer, where the next transaction may get a different server connection.
- **Failures are retried by re-running the whole transaction, reads included.** A `40001` can arrive on any statement or on `COMMIT`. Retrying only the failed statement, or re-sending values computed before the failure, repeats the decision the database just rejected.
- **Nothing outside the database happens inside it.** A transaction that may run three times must not call the bank, send the email or publish the event. Write an outbox row in the transaction instead (see `distributed-data-consistency`).

```python
import random, time
from psycopg.errors import SerializationFailure, DeadlockDetected

def run_serializable(pool, work, attempts=5):
    for attempt in range(attempts):
        with pool.connection() as conn:
            try:
                with conn.transaction():
                    conn.execute("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE")
                    return work(conn)        # does all of its reads again
            except (SerializationFailure, DeadlockDetected):
                if attempt == attempts - 1:
                    raise
                time.sleep(random.uniform(0, 0.05 * 2 ** attempt))
```

`work` takes the connection and its plain arguments, never a value read before the loop. Keep these transactions short. Under heavy contention on one group, step 4's single row serializes the writers more cheaply than repeated aborts.

### 6. Confirm the level you think you have

ORMs and frameworks hide where the transaction starts. Django's `transaction.atomic`, and Rails' `transaction` without `isolation:`, do not change the isolation level. Spring's `@Transactional(isolation = SERIALIZABLE)` is ignored when the method is called from inside the same class, because the call does not go through the proxy. Log or assert `current_setting('transaction_isolation')` from inside the path in a test.

### 7. Watch the rule in production

Run the rule as a query on a schedule: merchants over their daily limit, slots over capacity, customers with two open batches. Alert on any row returned. Count `40001` and deadlock retries, and alert on retries that ran out. See `observability-for-correctness` for invariants as queries.

## Common Rationalizations

**"It's all inside one transaction."**
At `READ COMMITTED` or snapshot isolation, two transactions can each check the rule, each pass, and each commit. A transaction makes your writes atomic, not your reads current.

**"We use REPEATABLE READ, so the read can't change under us."**
It does not change, and that is the problem. Each transaction keeps reading its own snapshot and never sees the other's insert.

**"We lock with SELECT FOR UPDATE."**
On the rows that exist. The payout, booking or batch that breaks the rule does not exist yet.

**"We turned on SERIALIZABLE."**
On this service. If the admin tool, the backfill or the support endpoint writes the same table at another level, those writes are not checked.

**"The retry handles serialization errors."**
Check what it retries. A retry of the last statement, or of a function that received the old balance as an argument, makes the same decision again.

**"The window is milliseconds."**
A double-click, a client retry and a webhook burst all arrive within milliseconds. The window is exactly where concurrent requests land.

**"We'll validate in the application, the database is just storage."**
The database is the only component that sees every writer at once.

## Red Flags

- `count()`, `sum()`, `exists()` or `first() is None` followed by an insert or an update of a different row
- `get_or_create` or upsert-by-select on something that must be unique, with no unique index behind it
- `SELECT … FOR UPDATE` used to protect an insert, in Postgres
- `REPEATABLE READ` chosen as the fix for a race between two different rows
- `SERIALIZABLE` on one service while scripts, admin tools or other services write the same tables at the default level
- A retry wrapper that catches `40001` but re-uses values read before the failure, or retries only the statement
- An HTTP call, email, payment or event publish inside a transaction that can be retried
- `SET SESSION` isolation through a transaction-mode connection pooler
- A business rule over many rows that exists only in application code, with no constraint, no guarded row and no invariant query

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **Interleave two transactions by hand.** Open two connections. Run A's check, then B's check, then A's write and commit, then B's write and commit. Assert B fails (constraint violation, zero rows updated on the guarded row, or `40001`) and the rule holds. Drive the order explicitly; a test that starts 50 threads and hopes for an overlap passes by luck. Where a statement blocks, run it in a thread, commit the other transaction, and assert the blocked one errors rather than succeeds.
2. **The constraint exists.** Insert a second open batch, or an overlapping booking, directly in SQL. Assert it is rejected. Fails when a migration drops the index.
3. **Every writer is covered.** Repeat test 1 with B taken from each other path that writes the table: the admin tool, the script, the support endpoint. Fails when one of them runs at a lower level or skips the guarded row.
4. **Retries re-read.** Force a `40001` on the first attempt of the wrapped work, for example with a third connection that writes the group between A's read and commit. Assert the second attempt reads the new state and makes the decision on it.
5. **No side effect runs twice.** Count external calls during test 4. Assert each happens once, after commit.
6. **The level is the one you meant.** From inside the real code path, read `current_setting('transaction_isolation')` (or `@@transaction_isolation`) and assert it.
7. **The invariant query finds a broken group.** Insert a violating set of rows in a test database and assert the scheduled check reports it.
