---
name: backup-and-point-in-time-recovery
description: Makes database backups restorable to a chosen moment within a measured time, and makes a restore safe for everything around the database, since a restore rewinds one store while the bank, the message broker, caches, search indexes and other services keep what happened after the restore point. Covers WAL and binlog archiving with no silent gaps, recovery targets and pausing before promotion, repairing damaged rows from a side restore instead of rewinding production, sequences that would reissue ids already sent outside, outbox and consumer offsets after a rewind, re-applying erasures, retention longer than detection time, backups an attacker or a mistake cannot delete, and timed restore drills. Use when setting up or reviewing backups, WAL archiving or PITR, or writing a restore runbook. Use when bad data or a bad migration must be undone, or after a restore left duplicates, reissued ids or missing data behind.
---

# Backup and Point-in-Time Recovery

## Overview

Nobody needs a backup. They need a restore, and the two are different claims. A backup job that has been green for a year says files were written somewhere. It does not say they can be read back, how long that takes, or how far back they go.

The second problem is less obvious. A restore puts one database back to a moment in the past, and nothing else goes with it. The bank still has the payouts sent after that moment. The topic still has the events. Consumers have committed offsets past them. The cache, the search index and the warehouse still hold the newer rows. Other services still hold the ids. The database is consistent with itself and inconsistent with everything it talks to, and most of the damage from a restore happens in the days after it "succeeded".

| Assumption | What happens |
|---|---|
| "Backups run nightly" | Nobody has timed a restore. A weekly base backup means replaying up to a week of WAL, and the one-hour RTO in the DR doc is fiction |
| "WAL archiving is on" | `archive_command` ends in `\|\| true`, so a full archive disk was reported as success and the WAL was recycled. Recovery stops at the gap |
| "We'll restore to just before the bad migration" | The whole database goes back, taking every good write since then with it |
| The sequence is restored with the data | Ids already sent to a bank or another service are issued again for different records |
| Outbox and offsets are someone else's problem | Published events come back as unpublished and go out twice; consumer offsets in Kafka are past changes the restore removed |
| Erasure is done when the row is deleted | The restore brings the row back, and the record of the erasure was in the same database |
| Seven days of retention | Silent corruption is found on day eleven, and every backup already contains it |
| Backups live in the production account | The credentials or the mistake that destroys production can delete the backups too |

## When to Use

- Setting up or reviewing backups, WAL or binlog archiving, snapshot schedules or point-in-time recovery for a database that holds money, orders or anything that is the only record of something
- Writing or reviewing a restore runbook, a DR plan, or the RPO and RTO a team promises
- Undoing a bad migration, a bad backfill, a `DELETE` or `UPDATE` without the right `WHERE`, or application corruption
- Before a risky migration, deciding how it would be undone
- Investigating what went wrong after a restore: duplicate payouts, reissued ids, missing changes, data that was erased coming back

**NOT for:**
- Replicas and failover inside one cluster, and whether an acknowledged write survives a node loss — see `write-durability-and-acknowledgement`. A replica copies a `DROP TABLE` within milliseconds; a backup is what goes back in time
- Promoting a secondary region — see `multi-region-and-replication-lag`
- Planning a migration so it can be rolled back without a restore — see `data-migration-and-backfill`. This skill is what happens after its point of no return
- Rotating the keys that encrypt backups or columns — see `secret-and-key-rotation`. Step 7 here says how long old keys must outlive the backups they protect
- Rebuilding a projection or read model from an event store — see `event-sourcing-and-projections`
- Making consumers safe to see an event twice — see `idempotency-and-exactly-once`. Step 5 here says why a rewind makes that certain

## Process

### 1. Write down the RPO and RTO, then measure them

RPO is how much committed data you can lose; RTO is how long until the system is back. Write both per database, and then measure what the setup actually gives you:

- **RPO** is bounded by how often WAL leaves the machine. With continuous archiving, it is the last unarchived segment, so set `archive_timeout` (for example 60 s) or a quiet database can sit on an unarchived segment for hours. With nightly dumps, it is a day.
- **RTO** is restore time, which is copying the base backup plus replaying every WAL segment since it. Replay of a busy week can take many hours. Take base backups often enough (daily full, or full plus differential or incremental) that replay fits the RTO, and time a real restore, because nothing else tells you.

On managed services, read what the service gives you: RDS point-in-time restore creates a new instance, with a latest restorable time usually about five minutes behind, and automated backups kept 1 to 35 days.

### 2. Archive WAL so a gap is impossible, or loud

Point-in-time recovery replays every segment in order and stops at the first one missing. One lost segment makes every later moment unreachable from earlier base backups.

```ini
# BAD: a full disk or an S3 outage is reported as success, and Postgres recycles the WAL
archive_command = 'pgbackrest --stanza=main archive-push %p || true'

# GOOD: a failure returns non-zero, Postgres keeps the segment and retries
archive_mode = on
archive_command = 'pgbackrest --stanza=main archive-push %p'
archive_timeout = 60
```

A failing archive keeps WAL on the primary until its disk fills, which is why people add `|| true`. Size the disk for a long archive outage and alert on `pg_stat_archiver.failed_count` and on the age of `last_archived_time`. If you choose to drop WAL to save the primary (pgBackRest's `archive-push-queue-max`), that is a decision to break PITR, and it must page someone.

Make each backup consistent on its own: `pg_basebackup` or a backup tool rather than copying a running data directory, `mysqldump --single-transaction` for InnoDB, `mongodump --oplog` on a replica set. Two databases dumped separately are two different moments. Pick one as the source of truth for a cross-store restore.

### 3. Mark the moment before risky changes

Before a migration, a backfill or a bulk fix, record where to come back to: `SELECT pg_create_restore_point('before-migration-0142')`, or note `pg_current_wal_lsn()` and the time. Restoring to a name or an LSN is exact. Restoring to a time guessed from a deploy log usually is not.

### 4. Repair from a side restore; rewind production only when it is unusable

When part of the data is damaged, do not put the whole production database back in time. Restore to a separate instance, stop just before the damage, and copy the correct rows back.

```ini
# postgresql.conf on the side instance, plus an empty recovery.signal file
restore_command = 'pgbackrest --stanza=main archive-get %f "%p"'
recovery_target_name = 'before-migration-0142'
recovery_target_action = 'pause'
```

With a time or an LSN instead of a name, add `recovery_target_inclusive = off` to stop just before it. `pause` stops at the target with the database readable. Check that the damage is absent and the newest good data is there before you go further. To go further forward, shut down, move the target later and start again; to go back, restore again from the base backup. Once promoted, the instance replays nothing more. Then write a repair: select the affected keys, compare side and production, and apply the difference to production through an audited script, leaving every change made since then in place. Rows changed both by the damage and by later legitimate writes need a decision per row, not a blanket overwrite.

Rewind production in place only when it cannot run as it is, and then follow step 5 for every system it talks to.

### 5. List what a rewind leaves behind, and fix each one

For every system that reads from, writes to or was told about this database, write down what it holds from after the restore point and what to do about it. The runbook has a section per system.

- **Ids sent outside.** A restored sequence issues ids again that the bank, a PSP or another service already holds for different records. Before reopening writes, move every such sequence past anything that could have been issued: `SELECT setval('payouts_id_seq', (SELECT max(id) FROM payouts) + 1000000)`. Postgres logs sequence values ahead of use, so a restored sequence may resume up to 32 values past the last id it had issued at the restore point. A small test therefore often shows no reuse at all, while a busy hour of production reuses thousands. Better, never send a sequence value outside; send an id that cannot repeat, such as a UUID.
- **External effects.** Payments, payouts, emails and provider calls after the restore point happened, and the database no longer knows. Reconcile the window against the provider's records and write the missing rows back before anything retries them.
- **The outbox.** Rows published after the restore point come back as unpublished and are sent again. Rows created after it are gone, but their events were delivered. Consumers must deduplicate on an event id stored in the outbox row, and that id must not come from a sequence the restore rewinds, or new events reuse the ids of delivered ones and are dropped as duplicates. The events for rows that no longer exist need a list and a decision.
- **Consumer offsets.** Offsets stored in Kafka are ahead of the restored database, so the changes they covered are not re-read. Reset the group to the restore time (`kafka-consumer-groups.sh --reset-offsets --to-datetime ... --execute`, with the group stopped) and rely on idempotent handling, or store offsets in the same transaction as the writes so the restore rewinds them too.
- **Caches, search indexes, the warehouse, files.** Flush or rebuild what was derived from rows that no longer exist. Object storage keeps files whose rows are gone.

### 6. Keep erasures outside the database they erase

A restore brings back rows deleted for privacy reasons after the backup was taken, and so does any non-production copy made from a backup. Keep the erasure log in a separate store, re-apply it after every restore and every copy, and state in the privacy policy how long erased data stays in backups.

### 7. Keep backups long enough, apart enough, and decryptable

- **Retention longer than detection.** Look at how long past corruption took to notice and keep at least that, plus monthly or weekly copies for longer. With one weekly full backup kept, the oldest restorable point is somewhere between zero and seven days ago.
- **Out of reach of production.** Write backups to another account or project, with credentials that can write but not delete, and object lock (S3 Object Lock in compliance mode) for the retention period. Ransomware and a mistaken `terraform destroy` both delete what production credentials can delete.
- **Readable.** Keep the keys that encrypt backups, and columns inside them, for as long as the backups exist. A retired key makes every backup encrypted with it a file you cannot read.

### 8. Restore on a schedule and check the result

Automate a restore to a scratch instance every week, to a random point within retention, and check it: it starts, recent rows are within the RPO of the target, the invariant queries pass, and the time taken is under the RTO. Alert when it fails or runs long. Rehearse a rewind in staging once a quarter with the step 5 runbook.

## Common Rationalizations

**"The backup job has been green for a year."**
It has been writing files for a year. Until one is restored, you do not know they can be read, or how long it takes.

**"We have replicas."**
Replicas copy a bad `UPDATE` in milliseconds. They protect against losing a machine, not against losing data.

**"Restoring to just before the mistake is the cleanest fix."**
It also removes every legitimate write since then, and leaves the bank, the broker and the other services ahead of you.

**"The restore succeeded."**
The database came back. The sequences, outbox, consumer offsets, caches and providers have not been checked yet.

**"Seven days is plenty."**
Only if every corruption is noticed within seven days. Look at how long the last few took.

**"Archiving occasionally fails, so we made it non-blocking."**
Then the archive has holes, and PITR stops at the first one.

**"It's the managed database's job."**
The service keeps snapshots and logs. Sequences, downstream systems, erasures and the decision to rewind are yours.

## Red Flags

- `archive_command` that ends in `|| true`, `; exit 0`, or otherwise cannot fail
- No alert on archive failures or on the age of the last archived WAL
- One full base backup a week, with no record of how long a restore takes
- Retention shorter than the longest time a past data bug went unnoticed
- Backups in the same account as production, deletable with production credentials, with no object lock
- A restore runbook that ends at "promote and start the application"
- Integer ids from a sequence sent to a bank, a PSP or another service as references
- Kafka consumer offsets stored in Kafka for consumers that write to the database being restored
- Erasure records kept in the database they erase, or prod restores copied into staging without re-applying them
- A plan to "restore to before the migration" in place on production
- No restore point or LSN recorded before a risky migration or bulk update

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **A scheduled restore drill.** Every week, restore to a random point within retention on a scratch instance. Assert it starts, the newest commit is within the RPO of the target, invariant queries pass, and the duration is under the RTO. Fails when backups or WAL are missing, or when the RTO has drifted.
2. **Archiving cannot fail quietly.** Make the archive destination unwritable in a test environment and assert `archive_command` exits non-zero, `pg_stat_archiver.failed_count` rises and the alert fires. Fails with `|| true`.
3. **The oldest restorable point stays where you need it.** Alert when the earliest point you can recover to is more recent than the retention target.
4. **Backups survive production credentials.** Try to delete or overwrite a backup object with the credentials production uses, and assert it is denied.
5. **A rewind rehearsal leaves nothing behind.** In staging, run traffic, restore to a point in the past while consumers and the outbox relay are running, and apply the runbook. Assert the next id issued is above every id sent outside, consumers reprocess from the restore point without duplicate effects, republished outbox events are deduplicated, and erased records stay erased.
6. **A side restore stops where you told it.** Restore to a named restore point with `recovery_target_action = 'pause'` and assert the damage is absent and the last good change is present.
