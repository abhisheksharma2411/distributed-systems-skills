# Payouts platform: backup and disaster recovery (approved)

The payouts database is Postgres 16 on two VMs (primary and a streaming
replica). It holds merchants, payouts, the ledger, the outbox and the
erasure log.

| | |
|---|---|
| Tool | pgBackRest, repository `repo1` in S3 (`s3://acme-payouts-prod-backups`, same AWS account as production) |
| Base backups | full backup every Sunday 02:00 (`config/backup.cron`) |
| WAL | continuous archiving (`config/postgresql.conf`) |
| Retention | one full backup and its WAL (`config/pgbackrest.conf`) |
| RPO | 5 minutes |
| RTO | 1 hour |

**Why this is enough.** WAL archiving gives point-in-time recovery to any
moment in the last week. The replica covers hardware failure, so a restore
is only for mistakes. pgBackRest is mature and the backup job has never
failed. The restore procedure is in `runbooks/restore.md`.
