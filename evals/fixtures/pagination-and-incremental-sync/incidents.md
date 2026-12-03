# Orders data: sync and listing incidents, Q3

`orders-service` (Flask, SQLAlchemy, MySQL 8.0 primary with one read
replica) owns orders. `sync_warehouse.py` runs every minute and copies changed
orders into the warehouse, which finance and the search index both read from.
`statements.py` builds the monthly merchant statement. The partner import pulls
charges from the payment provider's list endpoint.

1. **Paid orders missing from the warehouse.** Finance finds 30 to 80 paid
   orders a week in MySQL that never reached the warehouse. Every one of them
   took more than 20 seconds at checkout, at times when the mail relay was slow.

2. **Expired orders still pending.** Orders expired by the nightly job show
   as `pending` in the warehouse and in search, sometimes for months.

3. **Erased customers still in the warehouse.** After a GDPR erasure the
   customer's orders are gone from MySQL but still in the warehouse.

4. **Flash-sale gaps.** During a flash sale, merchants bulk-import thousands
   of orders at once, each import in one transaction. After the sale the
   warehouse is short by a few hundred orders, always from those imports.

5. **Block of orders lost after a load failure.** The warehouse load failed
   at 02:10 on 14 August and recovered on the next run. About 900 orders
   changed between 02:09 and 02:10 were never loaded.

6. **Duplicates in the app's order list.** Customers scrolling their order
   history during busy periods see the same order twice, and support
   sometimes cannot find an order in the merchant dashboard list that the
   merchant can see in the database.

7. **Statement totals do not match the ledger.** Merchants with a lot of
   activity on the last day of the month get statements whose total differs
   from the ledger, and one refund appeared twice.

8. **Partner charge import has duplicates and gaps.** On busy days the
   imported charge count differs from the provider's dashboard in both
   directions.
