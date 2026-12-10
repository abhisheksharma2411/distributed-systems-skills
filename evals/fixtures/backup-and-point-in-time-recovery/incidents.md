# Payouts platform: the 18 November restore, and one from October

On Wednesday 18 November at 14:05 UTC a migration's backfill set
`status = 'approved'` on 61 000 settled payouts. It was noticed at 14:50,
writes were stopped at 14:55, and the database was restored in place with
`runbooks/restore.md` to 14:00. Writes resumed at 00:40 the next day.

1. **The restore took 9 hours 40 minutes.** The DR doc promises one hour.
   The first attempt fetched Sunday's full backup (2.1 TB, 2 h 10 min) and
   replayed WAL for 3 hours before it failed (incident 2). The second attempt
   took another 3 h 50 min. Nobody had timed a restore before.

2. **The first restore attempt could not reach 14:00.** Recovery stopped at
   a missing WAL segment from 16 November, 03:10. The archive bucket had
   rejected writes for 40 minutes that night after a KMS permission change.
   The second attempt used a manual base backup taken on 17 November for an
   unrelated upgrade, which is the only reason a recent restore was possible
   at all. The backup job and the archiver both reported success that night,
   and no alert fired.

3. **Fifty minutes of good work disappeared.** 1 900 payouts created between
   14:00 and 14:55, 230 merchant sign-ups, and every status update from the
   bank's settlement callbacks in that window were gone after the restore.
   Only the 61 000 payouts touched by the backfill had been wrong.

4. **Merchants not paid for two days.** After writes resumed, the bank
   answered `409 duplicate client_reference` for new payouts. The sender
   marked them `sent`. 1 870 new payouts were never paid until merchants
   complained. Their ids were between 4 410 220 and 4 412 120.

5. **Merchant bank-account changes lost.** Merchants who changed their bank
   account between 14:00 and 14:55 were paid to their old account on
   20 November. The onboarding service has the changes. `payouts` does not.

6. **Erased customers came back.** Two customers whose data was erased on
   request at 14:20 and 14:35 were found in the payouts database in December.
   Their entries are missing from `erasure_log`.

7. **October: no backup old enough.** A bug that zeroed `fee_bps` for 3% of
   merchants shipped on 2 October and was found on 13 October. The oldest
   restorable point was the full backup of Sunday 11 October, already after
   the bug. Fees were rebuilt
   from invoices by hand over a week.
