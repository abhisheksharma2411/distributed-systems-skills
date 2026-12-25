---
name: pagination-and-incremental-sync
description: Reads a dataset that is being written to, a page at a time or as "everything changed since last time", so a row inserted, updated, deleted or committed late between two reads is neither skipped nor read twice. Covers keyset cursors on a unique order, high-water marks that trail the commit horizon, overlap re-reads applied by version, deletes a poller cannot see, and reconciliation that proves the copy is complete. Use when writing or reviewing a list endpoint, a page token, an export, a sync into a warehouse, search index or partner system, or any query of the form `WHERE updated_at > :last_seen`. Use when a copy is missing rows that exist in the source, a paginated listing shows an item twice or never, or a sync drifts a little every day.
---

# Pagination and Incremental Sync

## Overview

Two reads look too simple to get wrong: "give me the next page" and "give me what changed since last time". Both run against a table other requests are writing to while the reader works through it, and both have defaults that drop rows without an error. The copy is short by a few rows a day, and the gap is found by a customer, an auditor or a reconciliation, long after the logs that would explain it have expired.

| Defect | How it shows up |
|---|---|
| `OFFSET` paging over a table that is being written | An insert or delete ahead of the reader shifts every later row: one item shows up on two pages, another on none |
| Ordering by a column that is not unique | Rows sharing the boundary value of a page are skipped (`>`) or repeated (`>=`) |
| A high-water mark taken from the rows read (`max(updated_at)`) | A transaction that stamped its rows earlier but committed later is behind the mark when it becomes visible, and is never read |
| A high-water mark taken from the reader's clock (`last_sync = now()`) | Rows committed on the primary but not yet on the replica the reader used, or stamped by a writer whose clock is behind, are older than the mark |
| An auto-increment id used as the change cursor | Ids are handed out at insert and become visible at commit; id 1001 can commit after 1002 |
| Hard deletes, polled by `updated_at` | A deleted row has no `updated_at`; the copy keeps it for ever |
| A sync that saves its cursor and its applied rows separately | A crash between the two re-reads a page (harmless only if apply is idempotent) or skips one (never harmless) |

## When to Use

- Writing or reviewing a list endpoint, a page token or a "load more" cursor
- Writing a job that copies changes into a warehouse, a search index, a cache, a CRM or a partner's system
- Any query of the form `WHERE updated_at > :last_seen`, `WHERE id > :last_id` or `LIMIT :n OFFSET :m`
- Paging through a third-party list endpoint (a payment provider's charges, a CRM's contacts) to import or reconcile them
- Investigating a copy that is missing rows the source has, a total that does not match between two systems, or a listing that shows an item twice

**NOT for:**
- An event store's global position, whose gaps have the same cause — see `event-sourcing-and-projections`, which owns that case. This skill is the same problem on ordinary tables and APIs
- Routing a read to a replica and read-your-writes — see `multi-region-and-replication-lag`
- Publishing changes reliably from the writer's side (outbox, dual writes) — see `distributed-data-consistency`. A commit-ordered outbox is the best input this skill can have
- Consuming a broker topic, offsets and acks — see `queue-semantics-and-replay`
- Running the commit-ordered feed from step 3 — replication slots, the snapshot handoff, WAL retention, failover and what change events contain — see `change-data-capture-and-replication-slots`
- Claiming the window a scheduled sync run covers, overlap between runs and missed runs — see `scheduled-jobs-and-distributed-cron`
- Totals by hour or day over events that arrive long after they happened — see `event-time-and-late-data`. This skill finds every changed row; that one decides which total the row belongs to
- A one-off backfill during a schema change — see `data-migration-and-backfill`
- Recovering webhooks missed during downtime — see `webhook-delivery-and-consumption`

## Process

### 1. Name the guarantee the reader needs

Three readers that look alike need different things. Write down which one this is before choosing a mechanism.

| Reader | Needs | Mechanism |
|---|---|---|
| A person browsing a list | No item twice and none skipped within one session; staleness is fine | Keyset cursor on an immutable, unique order (step 2) |
| An export or a report | A consistent snapshot: totals that add up, as of one moment | One snapshot transaction, or an exported snapshot shared by parallel readers (step 7) |
| A sync into another system | Every change eventually, deletes included, applied once in effect | A commit-ordered feed, or a trailing high-water mark with overlap and idempotent apply (steps 3 to 6) |

### 2. Page with a keyset cursor on a unique, immutable order

`OFFSET` counts rows, and the rows move. Replace it with a cursor that names the last row read.

```sql
-- page 1
SELECT id, created_at, ... FROM orders
WHERE tenant_id = :t
ORDER BY created_at, id
LIMIT 100;

-- next page: strictly after the last (created_at, id) returned
SELECT id, created_at, ... FROM orders
WHERE tenant_id = :t
  AND (created_at > :c OR (created_at = :c AND id > :i))
ORDER BY created_at, id
LIMIT 100;
```

- **The order must be total.** Add the primary key as the last sort column. `created_at` alone ties: MySQL `DATETIME` and `TIMESTAMP` default to whole seconds, and a bulk insert stamps thousands of rows with one Postgres `now()`.
- **The order must not change under the reader.** A list sorted by `updated_at` moves a row from page 3 to page 1 when it is edited mid-browse, and the reader never sees it. Sort a browsing list by something immutable.
- **Write the comparison out.** The row-value form `(created_at, id) > (:c, :i)` is correct in Postgres and MySQL 8, but MySQL has not always used an index for it. The expanded form above is the portable spelling. Check the plan against the index on `(tenant_id, created_at, id)` either way.
- **The cursor is opaque and carries what it depends on.** Encode the sort key values and the filter and sort they belong to, and reject a cursor replayed with a different filter. Sign it if the contents must not be edited by the client.
- **Paging a third-party API:** prefer its cursor (`starting_after=<id>`, a `next` token) over page numbers. A newest-first list paged by number shifts by one every time something new is created. Fix the upper bound when the run starts (`created[lt]=<run start>`) so the run ends and the next one picks up the rest.

### 3. Read changes in commit order, or trail the commit horizon

This is the step that loses data quietly. A row's `updated_at` (or its id) is assigned **before** the transaction commits, and it becomes visible **at** commit. A transaction that runs for 40 seconds stamps its rows 40 seconds before anyone can read them. A poller that advances its mark to `max(updated_at)` of what it saw has, by then, moved past them for good.

Choose one of these, in order of preference:

1. **A commit-ordered feed.** Logical replication or CDC (Postgres logical decoding, the MySQL binlog, Debezium over either) delivers changes in commit order, deletes included. If one exists, consume it and stop polling the table.
2. **A trailing high-water mark.** Only read up to a bound that every in-flight transaction is guaranteed to be past, and store that bound, not the newest row seen:

   ```sql
   -- :horizon = database now() minus the longest a transaction may stay open
   SELECT ... FROM orders
   WHERE (updated_at, id) > (:mark_ts, :mark_id)
     AND updated_at < :horizon
   ORDER BY updated_at, id
   LIMIT 500;
   ```

   The margin is only a guarantee if the database enforces it: `idle_in_transaction_session_timeout` and `transaction_timeout` (Postgres 17) or `statement_timeout`, `innodb_lock_wait_timeout` and a maximum on how long a request may hold a transaction. A margin set from "transactions are usually fast" is a guess. On Postgres, the oldest open transaction can be read instead of assumed (`pg_snapshot_xmin(pg_current_snapshot())` against a `xid8` column the writer stores).
3. **Overlap and dedupe.** Re-read a window behind the mark on every poll (`updated_at > :mark - interval '10 minutes'`) and let step 5's version check discard what was already applied. Use this as the backstop under 2, not as the only mechanism, because it has no bound it can prove.

### 4. Stamp changes with one clock, on every write path

- Set `updated_at` in the database, on every update: a trigger, or `ON UPDATE CURRENT_TIMESTAMP(6)` in MySQL. An application that sets it in code forgets it on one path (a bulk `UPDATE`, an admin script, a migration), and that path's changes never sync.
- Use the database's clock, not each application host's. Two writers with skewed clocks stamp out of order, and the trailing mark in step 3 is only as good as the clock that stamped the rows (`clock-and-time-correctness`).
- Store a version counter alongside it (`version = version + 1` on every write). The timestamp says when to look; the version says whether what you found is newer than what you have.

### 5. Apply idempotently and save the cursor with the data

Overlap, retries and restarts all re-deliver rows the target already has. Make that harmless.

- **Upsert by key with a version guard:** apply only if the incoming version is newer than the stored one. Without the guard, an overlap re-read can overwrite a newer copy with an older one (`optimistic-concurrency-and-lost-updates`).
- **Save the cursor after the page is applied,** in the same transaction when the target is a database. When it is not (a search index, a partner API), save it after the target acknowledges, and rely on idempotent apply for the page that is re-read after a crash. Saving it before applying skips the page on a crash.

### 6. Make deletes visible, then prove the copy is complete

A poller of `updated_at` cannot see a row that no longer exists.

- **Soft delete** (`deleted_at`, which also bumps `updated_at` and `version`), or a **deletion log** written by a trigger in the same transaction as the `DELETE`. Purge tombstones only after every consumer's mark has passed them.
- **Reconcile on a schedule.** Compare the source and the copy by key range: count and a checksum over `(id, version)` per range, then drill into ranges that differ. This catches what every mechanism above missed, including the one you have not thought of yet, and turns "the copy might be short" into an alarm with a number (`observability-for-correctness`).

### 7. For an export, read one snapshot

Paging an export across many transactions reads each page at a different moment: a transfer between two accounts on different pages is counted twice or not at all, and the totals do not add up. Run the export in one `REPEATABLE READ` transaction, or share one snapshot between parallel workers (`pg_export_snapshot()` and `SET TRANSACTION SNAPSHOT`, `mysqldump --single-transaction`), and record the moment it is as of. Run it on a replica if it is long, and keep it under the replica's limit for long queries (`max_standby_streaming_delay` on Postgres cancels them).

## Common Rationalizations

**"Offset pagination is fine, nobody pages that far."**
The problem is not depth. One insert at the head while a reader is on page 2 moves a row from page 2 to page 3, and the reader sees it twice. A delete hides one.

**"`updated_at` has microsecond precision, so ties don't happen."**
A bulk update stamps every row with the same transaction time, and MySQL columns default to whole seconds. Add the primary key to the order anyway; it costs nothing.

**"We take the max `updated_at` we saw, so we can't miss anything older."**
You can, because older rows can become visible after newer ones. A long transaction commits with timestamps from when it started.

**"Our transactions are short."**
Usually. The one that is not is a deploy, a lock wait or a batch job, and it is the one that drops rows. Enforce a maximum in the database, then trail by it.

**"The sync has been running for a year, the copy is fine."**
Nobody has counted. A copy that drops 0.01% of changes looks correct to everyone until a reconciliation runs.

**"Deletes are rare, we'll handle them later."**
Every row deleted until then stays in the copy, which keeps showing a cancelled order, a removed user or a revoked permission.

## Red Flags

- `LIMIT ... OFFSET ...` in a sync, an export, or an API listing of data that changes
- `ORDER BY created_at` or `ORDER BY updated_at` with no unique column after it
- `WHERE updated_at > :last` where `:last` is `max(updated_at)` of the previous page, or the reader's `now()`
- `WHERE id > :last_id` over an auto-increment or sequence column, as a change cursor
- `updated_at` set in application code, or missing from bulk `UPDATE` statements and admin scripts
- A sync with no handling of `DELETE`, and no reconciliation job
- A cursor saved before the page it describes is applied
- Upserts in the target with no version comparison
- An export that pages across many transactions and reports totals

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **Inserts while paging.** Read page 1. Insert a row that sorts before the cursor and delete one that sorts after it. Read the rest. Assert every row that existed throughout is read exactly once.
2. **Ties at the page boundary.** Insert 1,000 rows with the same `created_at`, page by 100. Assert 1,000 distinct ids are read.
3. **A late commit.** Open transaction A and update a row. In transaction B, update another row and commit. Run the sync. Commit A. Run the sync again. Assert A's row reaches the target. This is the test a `max(updated_at)` mark fails.
4. **Every write path bumps the stamp.** Update a row through the ORM, a bulk `UPDATE` and the admin script. Assert each one is picked up by the next sync.
5. **Deletes.** Delete a synced row. Assert the target removes it.
6. **Crash between apply and cursor.** Kill the sync after it applies a page and before it saves the cursor. Restart it. Assert the target is unchanged and nothing is missing.
7. **An older copy never overwrites a newer one.** Apply version 3 of a row, then deliver version 2 through the overlap window. Assert the target keeps version 3.
8. **Reconciliation finds a gap.** Delete one row from the copy directly. Assert the reconciliation job reports that key range.
