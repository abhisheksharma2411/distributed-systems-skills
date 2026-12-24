# Marketplace platform: incidents since sharding

Merchants, orders and balances were split over four Postgres 16 shards in May,
by a hash of the merchant id. The API runs 40 pods. Statements and the
warehouse load are separate services with their own code.

1. **Statements reach a different quarter of merchants each month.** The
   statements job logs `merchant ... not found, skipping` for about three in
   four merchants. The merchants exist, and re-running the job sends to a
   different set, some of whom already had one.

2. **Fifth shard, rolled back.** On 9 September, `shard4` was created empty and
   `SHARD_COUNT` was changed from 4 to 5 in a rolling deploy that took 20
   minutes. Most merchants saw an empty order history, and support tickets came
   in at once. The change was rolled back after 35 minutes. Histories returned,
   but about 1 900 orders confirmed to customers during that time cannot be
   found by their merchants.

3. **Orders missing after a move.** Merchant 1182 has about a third of all
   traffic. On 14 October it was moved from `shard2` to `shard4` with
   `runbooks/move-merchant.md`. The last catch-up pass copied 16 rows. The next
   day, 248 orders with confirmation emails and captured payments were in
   neither the merchant's history nor the database.

4. **The warehouse has a quarter of the orders.** `analytics.orders` holds 1.1
   million rows. The shards together hold 4.2 million. The load has never
   failed, and re-running it changes nothing. Some orders show another
   merchant's total from one night to the next.

5. **Password reset opened the wrong account.** An owner asked for a reset and
   got into a merchant account they had abandoned a year ago, not their
   current one. 312 email addresses now belong to two or more merchants.
   `owner_email` has a unique constraint.

6. **Balances do not add up.** A nightly job sums `balances` over the shards
   while transfers run and compares the result with the bank. It alerts most
   nights and is usually fine when someone re-runs it, so the alert was muted.
   On 2 November, an API pod was killed for using too much memory, and since
   then the total has been short by 48 000.

7. **Orders skipped in the back office.** Support pages through the newest
   orders to find one a customer mentions. Orders they know exist appear on no
   page. The first page is always right.
