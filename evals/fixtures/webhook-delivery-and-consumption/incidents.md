# Payments platform: open webhook incidents

We receive PayCo's webhooks in `receiver.py` (two API pods behind a load
balancer) and send our own `order.updated` webhooks to merchants from
`sender.py` (one worker pod). PayCo's dashboard shows the delivery log for
our endpoint, and PayCo has an events API that lists events by time.

1. **Signature mismatches.** Since launch, PayCo signature checks fail for a
   few merchants, all with accented characters in the customer name. INC-2291
   changed the mismatch from a 400 to a warning so we stop losing payments.
   PayCo says their signatures are correct.

2. **Endpoint disabled over the long weekend.** On Black Friday PayCo marked
   our endpoint as failing (most deliveries took over 10 seconds) and
   disabled it on Saturday. It was re-enabled on Tuesday after a merchant
   asked why no orders had moved to paid. Finance's month-end close found
   about 1,900 payments that PayCo settled and that are not in our ledger.

3. **Second partial refunds missing.** Merchants that refund an order in two
   parts see only the first refund in our ledger. PayCo's log shows both
   `charge.refunded` events delivered with a 200.

4. **Refunded orders showing as paid.** A few dozen orders refunded within a
   minute of payment are `succeeded` in our database. PayCo shows them
   refunded.

5. **Lost settlements after a pod restart.** Some payments have a
   `processed_webhooks` row but no settlement in the ledger. They line up
   with pod restarts during deploys.

6. **All merchants' webhooks hours late.** On Monday every merchant's
   `order.updated` webhooks were delayed by up to four hours. One merchant's
   endpoint had been hanging until timeout since the morning.

7. **Merchants double-shipping.** Two merchants ship orders twice. Both say
   they deduplicate on our event `id`, and both have slow endpoints that time
   out on the first attempt. Some other merchants say they never received
   updates for orders around the Monday incident.
