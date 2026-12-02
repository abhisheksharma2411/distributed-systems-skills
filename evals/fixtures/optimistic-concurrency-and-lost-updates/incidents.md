# Storefront: lost-update incidents, October and November

Storefront runs Django 5 on MySQL 8 (InnoDB, default isolation), 6 API
replicas and 4 fulfilment worker replicas. Every handler runs inside
`ATOMIC_REQUESTS`.

1. **Wallet top-ups missing.** The month-end wallet reconciliation is short
   by 41 top-ups. Each missing one arrived from the payments webhook within
   a second of another top-up or a support-tool credit for the same
   customer. Both requests logged success.

2. **Cancelled and shipped.** 23 orders were refunded in full and also
   shipped. In each case the customer pressed Cancel a few seconds after
   payment, while a fulfilment worker was booking the courier. The order
   row now says `shipped`.

3. **Support notes reverting a cancellation.** A support agent added a
   note to an order the customer had just cancelled. The order went back
   to `pending` and was shipped the next morning.

4. **Price edits disappearing.** Two merchandisers had the same product
   open in the admin UI. One changed the price, the other the name, a few
   minutes apart. The price change is gone. The audit log shows two
   successful `PUT`s.

5. **Feature toggles flipping back.** The promotions screen and the
   shipping screen both edit `Product.settings`. Turning on
   `free_shipping` sometimes turns `promo_badge` back off, and the reverse.

6. **Stock drifting during the warehouse sync.** During the hourly
   warehouse feed, stock counts drift from the warehouse's numbers by a
   few units on busy products. The adjust_stock retries were added after
   the first drift report. Drift continued, and sometimes got worse.
