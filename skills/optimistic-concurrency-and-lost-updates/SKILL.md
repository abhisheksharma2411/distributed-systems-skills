---
name: optimistic-concurrency-and-lost-updates
description: Finds and fixes read-modify-write races, where two writers load the same row, document or resource, each change it, and the later save silently discards the earlier one. Covers atomic in-place updates, version columns checked on write, conditional state transitions, ETag and If-Match on HTTP APIs, and retrying a conflict without repeating the overwrite. Use when code loads a record, changes it in application code, and saves it back. Use when adding a version column or optimistic locking to an ORM model, or deciding whether an update endpoint should require If-Match. Use when an edit, a top-up, a stock adjustment or a status change was accepted and then vanished.
---

# Optimistic Concurrency and Lost Updates

## Overview

A lost update needs nothing exotic: two requests, one row, and code that reads, decides and writes in three steps.

```
A: SELECT balance → 100          B: SELECT balance → 100
A: UPDATE balance = 100 + 50     B: UPDATE balance = 100 + 20      → 120, not 170
```

Both writes succeed. Neither caller sees an error. The database did exactly what it was told, and the first top-up is gone. Nothing in the logs connects the missing 50 to the request that wrote it, which is why these bugs are found by a reconciliation or a customer, not by a test.

Transactions do not fix this on their own. At the default isolation level in Postgres (`READ COMMITTED`) and MySQL InnoDB (`REPEATABLE READ`), the sequence above loses the update inside two transactions just as well as outside them. The plain `SELECT` reads a value, the application computes from it, and the `UPDATE` writes the computed value over whatever is there by then.

| Shape | How it shows up |
|---|---|
| Load, change in code, save | One of two concurrent increments, top-ups or stock adjustments disappears |
| ORM save that writes every column | A change to field X is reverted by a save that only meant to change field Y |
| A JSON or document column rewritten whole | Two features updating different keys of one settings blob; one key's change is lost |
| A status checked in code, then set | An order is both cancelled and shipped; a refund is issued for a voided payment |
| A full-resource `PUT` with no precondition | The second admin's form, loaded before the first one saved, overwrites the first one's edit |
| A version that is a timestamp | Two writes in the same second both pass the check |
| A conflict retried with the old result | The retry re-sends the value computed from stale data, and the overwrite happens anyway |

## When to Use

- Code that loads a row, document or object, changes it in application code, and writes it back
- An ORM `save()` on a model that more than one request, worker or job can touch
- A counter, balance, stock level or quota adjusted by reading it first
- A status transition (`pending → cancelled`) decided by an `if` on a value read earlier
- An update endpoint (`PUT`, `PATCH`) whose clients edit what they fetched earlier
- Adding a version column, `@Version`, `lock_version` or `version_id_col`
- Investigating an edit, an adjustment or a transition that succeeded and then was not there

**NOT for:**
- Mutual exclusion across processes for a whole sequence of work: a lease, a fencing token, leader election — see `distributed-locking-and-leases`. A single record's read-modify-write needs a conditional write, not a lock
- Appending to an event stream with an expected version — see `event-sourcing-and-projections`, which owns the append. This skill covers state stored as current values
- The same request arriving twice and applying twice — see `idempotency-and-exactly-once`. A lost update is two different requests where one vanishes; a duplicate is one request applied twice
- Designing balances as an append-only ledger so no row is ever read-modified-written — see `money-movement-correctness`
- A user who cannot see their own write because a read went to a replica — see `multi-region-and-replication-lag`
- Two services that each hold part of a fact and disagree — see `distributed-data-consistency`
- A rule over several rows, such as a daily limit, a capacity or "only one open", broken by two transactions that each wrote a different row — see `transaction-isolation-and-write-skew`. A version column cannot help when there is no shared row

## Process

### 1. Find every read-modify-write

Search for the shape, not for the word "concurrency". Each of these is a candidate:

- `obj = Model.objects.get(...)` … `obj.field = f(obj.field)` … `obj.save()`, and the same in every ORM
- `row = SELECT …` followed by `UPDATE … SET col = %s` with a value computed in code
- a JSON or document column loaded, merged in code (`settings.update(patch)`), and written back whole
- `if record.status == X:` followed by a write of a new status
- an HTTP handler that takes a full representation and stores it, where the client got that representation from an earlier `GET`
- a cache or replica read used to compute a write to the primary

For each, ask: can two of these run at the same time for the same record? Two API replicas, a worker and an admin tool, a retry and the original, two browser tabs. The answer is almost always yes, and "it is rare" is the reason it survives review.

### 2. Move the arithmetic into the write

Where the change is a function of the current value, let the database apply it to the current value. There is then nothing to lose.

```sql
UPDATE wallets  SET balance_cents = balance_cents + %(delta)s WHERE id = %(id)s;
UPDATE products SET stock = stock - %(qty)s WHERE id = %(id)s AND stock >= %(qty)s;   -- rowcount 0 = not enough stock
UPDATE accounts SET settings = jsonb_set(settings, '{notifications,email}', %(v)s) WHERE id = %(id)s;
```

```python
Wallet.objects.filter(pk=wallet_id).update(balance_cents=F("balance_cents") + delta)   # Django
```

Every store has the same primitive: MongoDB `$inc`, `$push` and `$set` on a dotted path; Redis `INCRBY` or a Lua script; DynamoDB `SET stock = stock - :q` with a `ConditionExpression`. The guard in the `WHERE` clause (`stock >= qty`) is the business rule, evaluated against the current row, and the row count says whether it held.

This is the first choice whenever the new value can be expressed from the old one. It needs no version, no retry and no conflict handling.

### 3. Where the decision needs code, write with the version you read

When the new state depends on logic that cannot be pushed into SQL (a pricing rule, a validation across several fields, a human's edit), carry a version and make the write conditional on it.

```sql
ALTER TABLE orders ADD COLUMN version bigint NOT NULL DEFAULT 0;

UPDATE orders
   SET shipping_address = %(address)s, version = version + 1
 WHERE id = %(id)s AND version = %(read_version)s;
-- rowcount 1: you won. rowcount 0: someone wrote since you read. Never ignore it.
```

- **The version is an integer that the write increments.** Not `updated_at`. A timestamp has a resolution (MySQL `DATETIME` is whole seconds unless declared with a precision), two writes inside it carry the same value, and both pass the check. Set by application hosts, it also inherits their clock skew.
- **Increment it on every write path**, including admin tools, bulk updates and migrations. One path that writes without bumping it lets every concurrent reader overwrite that write.
- **Read the version from the primary.** A version read from a replica or a cache is old by construction, so every write conflicts. If the code then retries without the condition, the stale value wins anyway.
- **Use the ORM's own support where it exists:** SQLAlchemy `version_id_col` (raises `StaleDataError`), JPA/Hibernate `@Version` (`OptimisticLockException`), ActiveRecord `lock_version` (`StaleObjectError`). Django has none built in; use `filter(pk=…, version=v).update(…, version=F("version") + 1)` and check the returned count.
- **Know what your driver's row count means.** MySQL reports *changed* rows by default, so an `UPDATE` that sets a column to the value it already has reports 0. With `CLIENT_FOUND_ROWS` (which Django's MySQL backend sets) it reports *matched* rows. Bumping the version on every write makes both readings agree.

### 4. Make every state transition a conditional write

A status checked in code and then written is a lost update on the status field. Put the expected current state in the `WHERE` clause.

```python
cancelled = Order.objects.filter(pk=order_id, status="pending").update(status="cancelled")
if not cancelled:
    order = Order.objects.get(pk=order_id)
    raise Conflict(f"order is {order.status}, it can no longer be cancelled")
```

Do this for every transition, including the ones run by workers and webhooks, so the shipping worker's `pending → shipped` and the customer's `pending → cancelled` cannot both succeed. Exactly one of them gets a row count of 1.

### 5. Stop writing whole objects when you changed one field

An ORM that writes every column turns an unrelated concurrent change into a lost update. Django's `save()` writes every field unless given `update_fields`; a handler that loads an order to change its note writes the old `status` back too.

- Pass the fields you changed (`save(update_fields=["note"])`), or use a queryset `update()`.
- For JSON and document columns, update the path that changed (`jsonb_set`, `JSON_SET`, MongoDB `$set` on `settings.notifications.email`), not the whole document.
- Dirty tracking (ActiveRecord, SQLAlchemy) narrows the window to the fields that changed. It does not close it for those fields; they still need step 2 or step 3.

### 6. Carry the version through HTTP: ETag and If-Match

When the read and the write are separate requests, a person or another service decides what to write based on what it fetched. The version must travel with the representation.

- Return the version as a strong `ETag` on `GET`. A weak ETag (`W/"…"`) never matches `If-Match`, which uses strong comparison.
- On `PUT` and `PATCH`, require `If-Match` and translate it into the conditional write from step 3. A mismatch is `412 Precondition Failed`.
- Refuse an unconditional update with `428 Precondition Required`. Otherwise the first client that omits the header brings the lost update back.
- Derive the ETag from the version column, not from a hash of the serialized body. A field added to the response changes every hash, and every client's next write fails.

The same pattern exists in systems you call: Kubernetes `resourceVersion` (409 Conflict), Elasticsearch `if_seq_no` and `if_primary_term`, etcd transactions on `mod_revision`. Send the precondition you were given back to them.

### 7. Handle the conflict on purpose

A conditional write that loses must lead somewhere deliberate. Two different answers, chosen per operation:

- **Machine decisions: re-read, re-decide, re-write.** The retry starts again from the read, recomputes from fresh state, and writes with the new version. Retrying the `UPDATE` with the value computed the first time is the original lost update with extra steps. Bound the attempts (3 to 5) with jittered backoff; a retry loop on a hot row turns into a contention storm.
- **Human decisions: return the conflict.** An admin edited the form based on what they saw. Applying their change on top of a newer state is a decision they did not make. Return 409 or 412 with the current state, and let them merge.

If conflicts are frequent, optimistic concurrency is the wrong tool for that record. Move to step 2's atomic update, serialize the writes through one owner (a queue per key), split the hot counter into shards that are summed on read, or take a short pessimistic lock (`SELECT … FOR UPDATE` inside a transaction that does no network calls).

## Common Rationalizations

**"It's inside a transaction, so it's safe."**
At `READ COMMITTED` and at MySQL's `REPEATABLE READ`, a plain `SELECT` followed by an `UPDATE` of a computed value still loses the other write. Postgres `REPEATABLE READ` raises a serialization error instead, which is safe only if something catches it and re-runs the whole read-decide-write.

**"Two people won't edit the same thing at the same time."**
It is not two people. It is a person and a worker, a webhook and a retry, a bulk import and an admin, two tabs of the same person. The window is the time between the read and the write, which for a form is minutes.

**"We use `updated_at` as the version."**
Two writes inside the timestamp's resolution carry the same value, and both pass. The column also moves when nothing meaningful changed, and stays put when a bulk path forgets to touch it.

**"The ORM only saves changed fields."**
That closes the window for the fields you did not change. The field you did change was still computed from what you read.

**"On conflict we just retry."**
A retry that re-sends the computed value repeats the overwrite. The retry has to start from the read.

**"Locking is simpler."**
A distributed lock around a single row's update adds a lease that can expire under a paused holder and a dependency that can be down. The database already owns the row and can check the condition atomically.

## Red Flags

- `get()` or `find()` followed by field assignment and `save()` in a handler, worker or webhook
- `SELECT` of a value followed by `UPDATE … SET col = %s` with that value changed in code
- `settings = {**row.settings, **patch}` written back as the whole column
- `if obj.status == "pending":` followed by a write to `status`, with no status in the `WHERE` clause
- A `PUT` or `PATCH` handler with no `If-Match`, or one that accepts the request when the header is missing
- `WHERE updated_at = %s` as the concurrency check
- A conditional `UPDATE` whose row count is never read
- A conflict handler that retries the same `UPDATE` statement, or falls back to an unconditional one
- A version read from a replica, a cache or a search index

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **Forced interleaving.** Two writers, a barrier after both have read and before either writes. Assert that both changes are in the final state, or that exactly one writer got a conflict. Never that one change silently vanished. A test that runs the two writers one after the other proves nothing.
2. **Remove the condition.** Delete `AND version = %s` (or the status in the `WHERE` clause) and rerun test 1. It must fail.
3. **Unrelated fields survive.** Writer A changes field X while writer B saves a change to field Y from an older load. Assert X keeps A's value.
4. **The conflict path re-reads.** Force one conflict. Assert the retry issued a fresh read and wrote a value computed from it, not the first attempt's value.
5. **HTTP preconditions.** `PUT` with a stale `If-Match` returns 412 and leaves the resource unchanged. `PUT` with no `If-Match` returns 428.
6. **One transition wins.** Fire cancel and ship at the same order concurrently, many times. Assert every order ends in exactly one of the two states, and only the winner's side effects ran.
7. **Every write path bumps the version.** For each code path that writes the table (API, admin, bulk job), assert the version changed.
