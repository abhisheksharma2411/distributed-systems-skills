---
name: change-data-capture-and-replication-slots
description: Runs change data capture from a database's own log (Postgres logical decoding, the MySQL binlog, Debezium over either) without filling the primary's disk, losing a window of changes, or handing consumers events that are missing the data they need. Covers starting from a snapshot consistent with the stream, the WAL a stalled slot retains, max_slot_wal_keep_size and what an invalidated slot really costs, slots that vanish on failover and failover slots on Postgres 17, replica identity and unchanged TOAST columns, binlog retention and row image, checkpointing on commit positions, idempotent apply of replayed changes, and schema changes mid-stream. Use when setting up or reviewing a CDC pipeline, a Debezium connector or a logical replication slot. Use when a slot is filling the disk, a downstream copy is missing a window of changes after a restart or failover, or change events arrive with missing columns or empty before-images.
---

# Change Data Capture and Replication Slots

## Overview

CDC is usually adopted because polling a table loses changes, and it fixes that: the log has every committed change, in commit order, deletes included. It brings three new ways to fail, and the database is on the hook for all of them.

First, **the source now keeps data for the consumer.** A Postgres replication slot pins every WAL segment its consumer has not confirmed. If the connector stops, the primary's disk fills, and the database that takes payments stops because a reporting pipeline was down over a weekend.

Second, **the position can be lost while everything looks healthy.** A slot that is invalidated, dropped and recreated, or that did not exist on the standby that was just promoted, starts at "now". The connector restarts, events flow, and the hours in between are missing from every downstream copy without a single error.

Third, **events do not contain what consumers assume.** With Postgres defaults, a delete carries only the primary key, an update has no before-image, and a large column that did not change arrives as a placeholder instead of its value.

| Assumption | What happens |
|---|---|
| "The connector restarts itself" | It failed on a schema change on Friday night. The slot kept every WAL segment since then, and on Sunday the primary ran out of disk |
| "`max_slot_wal_keep_size` protects us" | It protects the primary by invalidating the slot. Everything after the slot's position is now unreachable, and a new slot starts at the present |
| "We copy the table, then start streaming" | Changes committed between the copy and the slot's creation are in neither |
| "Failover is handled by Patroni" | On Postgres 16 and earlier, logical slots exist only on the primary. The promoted standby has none |
| "A delete event tells us which row was deleted" | It tells you the primary key. Routing by `merchant_id` or any other column finds nothing |
| "Every update carries the full row" | An unchanged TOASTed column arrives as `unchanged-toast-datum` from Postgres, which Debezium turns into `__debezium_unavailable_value`, and a loader writes that string over real data |
| "Each event is delivered once" | Delivery is at-least-once. After a restart, a consumer that adds amounts adds them twice |

## When to Use

- Setting up or reviewing Debezium, Postgres logical replication (publications and subscriptions), `pg_recvlogical`, a managed CDC service, or a MySQL binlog reader
- A primary's `pg_wal` growing, or a disk alert on a database that runs a CDC connector
- A downstream copy (warehouse, search index, cache, another service) missing a window of changes after a connector restart, a slot recreation or a failover
- Change events with null before-images, deletes that cannot be routed, or placeholder values in columns
- Planning a failover, a major-version upgrade or a schema change on a database that feeds CDC
- Consumers of a change stream that double-apply after restarts

**NOT for:**
- Polling a table with `updated_at` or an id high-water mark, and paging an API — see `pagination-and-incremental-sync`. That skill points at CDC as the better source; this one is how to run it
- Writing an outbox row in the same transaction as the business change, so there is something worth capturing — see `distributed-data-consistency`. Debezium's outbox router is one way to relay it; the outbox design is owned there
- Ack placement, poison messages and DLQ replay on the Kafka side — see `queue-semantics-and-replay`
- Physical replication lag, read routing and promoting a standby — see `multi-region-and-replication-lag` and `write-durability-and-acknowledgement`. This skill covers what a promotion does to logical slots
- Making a consumer's effect safe to repeat — see `idempotency-and-exactly-once`. Step 6 here says where the repeats come from
- Restoring the source database to a point in time — see `backup-and-point-in-time-recovery`, which covers what a rewind does to consumer offsets

## Process

### 1. Inventory the slots, the connectors and what each consumer needs

```sql
SELECT slot_name, plugin, database, active, wal_status,
       pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS retained
FROM pg_replication_slots;
```

Every slot needs an owner and a consumer that is still running. An inactive slot nobody recognises is pinning WAL for a project that ended. For each consumer, write down which tables it reads, whether it needs deletes, whether it needs the old values of a row or only the key, and whether it can tolerate a gap or must be rebuilt after one. Steps 5 and 6 depend on those answers.

### 2. Start from a snapshot that matches the stream

The initial copy and the stream must meet at one exact position. Copy first and create the slot afterwards, and every change committed in between is in neither.

Create the slot first, and copy at the snapshot it exports: `CREATE_REPLICATION_SLOT ... LOGICAL ... EXPORT_SNAPSHOT` on a replication connection, then `SET TRANSACTION SNAPSHOT` in a `REPEATABLE READ` transaction that does the copy. Debezium's initial snapshot and Postgres subscriptions do this for you. A hand-rolled `COPY` followed by `pg_create_logical_replication_slot()` does not.

On Postgres 16, with 1 000 rows copied, 7 inserted after the copy but before the slot existed, and 5 after that, the copy-then-slot target ended with 1 005 rows against 1 012 in the source. With the slot created first and the copy taken at its exported snapshot, the target had all 1 012.

The same applies every time you start again. Recreating a slot means taking a new snapshot, or the gap from step 3 becomes permanent.

### 3. Budget the WAL a slot may hold, and treat invalidation as data loss

A slot keeps every WAL segment from its `restart_lsn` onward, whatever `max_wal_size` says. On Postgres 16 with `max_wal_size` at 64 MB and the consumer stopped, a million 200-byte inserts left the slot retaining 260 MB, `pg_wal` at 288 MB, and the slot's `wal_status` at `extended`. Once the consumer caught up and a checkpoint ran, the slot held 3.7 MB and `pg_wal` was back to 64 MB.

- **Alert on retained WAL**, not only on the connector's health. Use `pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)` per slot, and `active = false` for longer than a few minutes. A failed connector task often shows as "restarting" or not at all.
- **Cap it with `max_slot_wal_keep_size`** (Postgres 13 and later), sized to the disk you can spare, so a dead consumer cannot stop the primary. The default, `-1`, is no limit.
- **Know what the cap does.** Past the limit, the slot is invalidated. On Postgres 16, with a 64 MB cap and 400 000 inserts, the slot went to `wal_status = lost`, and reading it failed with `can no longer get changes from replication slot "warehouse"` and `This slot has been invalidated because it exceeded the maximum reserved size`. A lost slot cannot be resumed. Dropping it and creating a new one starts at the present, so the only correct recovery is a new snapshot (step 2) or a bounded re-sync of the missed window that is reconciled afterwards. Write that into the runbook. "Drop the slot and restart the connector" is the step that loses the data.
- **Quiet databases.** WAL is shared by every database on the server, but a slot only sees changes in its own. A connector that confirms only the position of the last change it delivered never advances a slot on a database with no changes. In a test, 130 MB was written in another database; a slot in the quiet database that nobody confirmed held all of it, while one read by `pg_recvlogical`, which also confirms on the server's keepalives, was 2 MB behind once the next keepalive arrived about 30 seconds later. For Debezium, configure `heartbeat.interval.ms` and a `heartbeat.action.query` that writes to a heartbeat table in the captured database, so there is a change to confirm.
- **MySQL** keeps binlogs for `binlog_expire_logs_seconds` (2 592 000, 30 days, by default on 8.4). On Amazon RDS, binlogs are not retained unless `mysql.rds_set_configuration('binlog retention hours', N)` is set. A connector that is down longer than the retention finds its position purged and must snapshot again.
- **Drop abandoned slots** deliberately, after confirming that their consumer has gone.

### 4. Make the slot survive failover, or plan the re-sync

On Postgres 16 and earlier, logical slots are not replicated to physical standbys. In a test with a streaming standby, the promoted standby had no slots at all, and reading `warehouse` failed with `replication slot "warehouse" does not exist`. A connector that creates its slot automatically will create a new one at the present and carry on, and the changes between its last confirmed position and the failover are gone.

- **Postgres 17:** create the slot with `failover = true`, and on the standby set `sync_replication_slots = on`, `hot_standby_feedback = on`, `primary_slot_name`, and a `dbname` in `primary_conninfo`. On the primary, set `synchronized_standby_slots` to the standby's physical slot so that logical consumers never get ahead of the standby. In the same test on Postgres 17, the slot was on the promoted standby and delivered the 5 changes written after the last read and the one written while the standby was briefly away, with none missing. The cost is that decoding waits while that standby is away. With the standby stopped, `pg_logical_slot_get_changes` blocked until an 8 s `statement_timeout` cancelled it, logging every second `Logical replication is waiting on the standby associated with replication slot "standby1"`, so a broken standby stalls the pipeline until it is fixed or removed from the setting.
- **Before 17:** use your failover manager's support for logical slots if it has one, and test it. Otherwise, treat every failover as step 3's invalidation: snapshot again, or re-sync the window and reconcile.
- **Managed databases:** find out whether logical slots survive a failover, a major-version upgrade and a blue/green switchover on your service, and test it, because the answer differs between services and versions.
- **MySQL:** turn on GTIDs (`gtid_mode = ON`; it is `OFF` by default on 8.4) so that a connector can resume from the same transaction on a promoted replica. A binlog file name and offset mean nothing on another server.

### 5. Know what each event contains

What the log records about a row is set per table by `REPLICA IDENTITY` in Postgres and by `binlog_row_image` in MySQL. Checked with `test_decoding` on Postgres 16:

- **`DEFAULT`:** an update carries the new row and no old values. A delete carries only the primary key: `DELETE: id[bigint]:2`.
- **Unchanged TOAST columns:** a large value stored out of line, which the update did not touch, arrives as `unchanged-toast-datum` instead of the value. This is true for the new row even with `REPLICA IDENTITY FULL`.
- **`FULL`:** the old row is complete, including the large column, and a delete carries the whole row. The consumer (or the connector) has to take an unchanged TOAST value from the old row.

So choose per table, from step 1's list:

- If a consumer needs any column other than the key to handle a delete (routing, partitioning, auditing), set `REPLICA IDENTITY FULL` on that table, or make the consumer look the row up by key in its own copy.
- Never write a placeholder into a target. Check for it and keep the target's current value, as a `MERGE` that skips columns which arrived unchanged.
- `FULL` writes the whole old row to WAL on every update and delete, large values included. On Postgres 16, 1 000 status updates to orders carrying 8.4 kB of line items wrote 389 kB of WAL with `DEFAULT` and 8.4 MB with `FULL`, 22 times as much. Measure it on busy tables before turning it on, and prefer a lookup by key in the consumer's own copy where that is enough.
- MySQL needs `binlog_format = ROW` and `binlog_row_image = FULL` for complete events. `MINIMAL` sends only the changed columns and the key.
- **Deletes on Kafka.** Debezium writes a delete as two records with the row's key: the delete event, then a tombstone with a null value (`tombstones.on.delete`, on by default) so that log compaction can drop the key. A consumer has to accept a null value without crashing and act on the delete event itself. On a compacted topic, a consumer that rebuilds from the beginning after `delete.retention.ms` sees neither record, so the row is just absent. Rebuild a target from empty, never on top of an old copy, or the deleted rows survive.

### 6. Apply in commit order, checkpoint on commit positions, and expect repeats

Logical decoding delivers each transaction whole, at its commit, in commit order. Positions of individual changes are not in delivery order: a transaction that started first and committed last is delivered last, but its changes have lower LSNs. In a test, the change delivered second had LSN `0/1560E28`, lower than the first one's `0/1560F20`. A consumer that stores "the highest LSN I have seen" as its checkpoint, or skips anything below it as already processed, drops changes. Checkpoint on the commit LSN of the last transaction fully applied (Debezium's stored offsets carry `lsn_commit` and `lsn_proc` for this), and treat a change as seen only by commit LSN plus its position in the transaction.

Delivery is at-least-once everywhere along the way. The slot's confirmed position, the connector's stored offset and the Kafka consumer offset are three separate checkpoints, and any restart replays from the oldest. So:

- Apply state, not deltas. Upsert the row's current values with a version check (`WHERE target.version < :version`), instead of `balance = balance + :amount`. A consumer that must apply amounts dedupes on the event's position in a table updated in the same transaction as the effect.
- Confirm a position to the source only after the target write is durable.
- Keep one key's changes in one Kafka partition (Debezium keys messages by primary key). Repartitioning by another column loses per-row order.

### 7. Plan schema changes against the stream

Postgres does not decode DDL. On Postgres 16, an `ADD COLUMN` and a type change produced empty transactions from `test_decoding` and nothing from pgoutput; pgoutput sent a new relation message, with the new column, just before the next insert. Debezium updates its schema from that. Consumers see a new shape mid-stream, with no event marking the change.

- Change consumers first, so they tolerate an added column and a missing one, and change the table second. A column rename is a drop and an add as far as a consumer is concerned.
- A type change that the schema registry or the connector rejects stops the connector, and step 3's alert is what notices.
- Tables added to the database are not captured until they are added to the publication or the connector's include list, and they need their own snapshot.

### 8. Reconcile the copy against the source

A gap from a lost slot or a failover produces no errors. Compare the source and each target on a schedule: counts and checksums per key range and per day, plus the newest row's age. That comparison is what finds the window you lost, and it is how you prove that a re-sync closed it. `pagination-and-incremental-sync` describes reconciliation by key range.

## Common Rationalizations

**"Kafka Connect restarts failed tasks."**
Some failures, such as a schema it cannot convert, fail the task for good. The slot keeps all WAL in the meantime.

**"We set `max_slot_wal_keep_size`, so the disk is safe."**
The disk is safe. The data after the slot's position is not, and the runbook has to say how you get it back.

**"The connector came back up and events are flowing."**
Flowing from where? A new slot starts at the present. Check the gap before closing the incident.

**"Failover is transparent."**
To applications on Postgres 16, yes. Not to a logical slot, which stayed on the old primary.

**"FULL replica identity is too expensive."**
Sometimes it is: 22 times the WAL for status updates on rows with large columns, in step 5's test. Then the consumer looks the key up in its own copy. Ignoring deletes it cannot route is not one of the options.

**"Debezium gives us exactly-once."**
Debezium delivers at least once. Exactly-once comes from how the consumer applies events.

**"The schema change is backward compatible."**
For the application. Check it against the connector's converter and every consumer of the topic.

## Red Flags

- No `max_slot_wal_keep_size`, and no alert on WAL retained per slot
- Monitoring that watches the connector's status but not the slot's lag
- A runbook that says to drop the slot and restart the connector, with no re-snapshot or re-sync
- Inactive slots in `pg_replication_slots` that nobody can name
- Postgres 16 or earlier with automatic failover and a logical slot, and no plan for the slot
- Consumers that route or filter deletes by a non-key column on a table with `REPLICA IDENTITY DEFAULT`
- A loader that writes every column of the after-image into the target, placeholders included
- Consumers that crash on a tombstone, or rebuild a target on top of its old contents
- Consumers that apply deltas (`+=`) or keep "highest LSN seen" as a checkpoint
- An initial load done with `COPY` or `pg_dump` before the slot was created
- MySQL CDC without GTIDs, or binlog retention shorter than the longest plausible connector outage
- No reconciliation between the source and the CDC targets

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **The initial load meets the stream.** Write to the source continuously while the initial snapshot runs, then compare source and target by key. Assert they match. Fails when the copy is taken before the slot exists.
2. **A stopped consumer pages before it hurts.** In staging, stop the connector and write steadily. Assert the retained-WAL alert fires before `max_slot_wal_keep_size` is reached, and that invalidation pages and leads to a snapshot, not a restart.
3. **Failover keeps the position.** Promote the standby in staging while writes run. Assert the slot exists on the new primary and the reconciliation in check 7 finds no gap. On Postgres 16 and earlier this check fails until a re-sync step exists.
4. **Deletes and unchanged large columns.** Update a row's small column while leaving a large column unchanged, then delete a row. Assert the target keeps the large value and removes the deleted row in every index or partition it lives in.
5. **Replays do not double-apply.** Kill the consumer after it applies a batch and before it commits its checkpoint, then restart. Assert every balance and count matches the source.
6. **Commit order.** Commit a long transaction after a short one that started later. Assert the consumer applies both and the checkpoint does not skip either.
7. **A scheduled reconciliation.** Daily counts and checksums per key range between the source and each target, with an alert on any difference and on the age of the newest replicated row.
