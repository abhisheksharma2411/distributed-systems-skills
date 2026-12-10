# Merchant platform: incidents where a rule held per request and broke overall

The platform runs on Postgres 16 with psycopg 3. Eight API replicas and four
workers share one primary. Unless a module says otherwise, transactions run at
the server default, `READ COMMITTED`.

1. **Daily payout limit exceeded.** Merchant 4411 has a daily payout limit of
   10 000.00. On 3 November it was paid 10 700.00: two payouts of 800.00 and
   900.00 created 40 ms apart by the merchant's own integration. Both requests
   logged `limit check ok: 9000.00 + amount <= 10000.00`. After the first
   report in October, `create_payout` was moved to `REPEATABLE READ`. It
   happened again twice in November.

2. **Two open batches for one merchant.** The nightly settlement found
   merchants with two batches in status `open`, each holding about half of the
   day's payouts. One batch was settled and the other was left open until a
   support ticket. `open_batch` locks the open batch with `FOR UPDATE` before
   creating one.

3. **Pickup slot overbooked.** The 09:00 slot at the Pune warehouse has room
   for three couriers. Four were booked for 14 November, and one courier
   waited two hours. All four bookings arrived within the same second from the
   dispatch planner.

4. **Merchant left with no approvers.** Payouts above 5 000.00 need an
   approver, and a merchant must always have at least one. Two admins at
   merchant 812 each removed the other from the approver list at the same
   time. Both requests returned 200, and the merchant's large payouts were
   stuck until support added an approver by hand.

5. **Bank transfers sent twice.** Wallet-to-bank transfers were moved to
   `SERIALIZABLE` with a retry wrapper in August, after wallets went negative.
   Since then the bank has returned 37 duplicate transfers in a month, all on
   busy afternoons. Each duplicate has one `transfers` row and two bank
   references in the bank's statement.

6. **Negative wallets on support days.** Wallet balances still go below zero,
   rarely, and only on days when the support team made manual debits with the
   adjustment tool. The tool checks the balance before debiting.
