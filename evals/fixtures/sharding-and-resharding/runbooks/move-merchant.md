# Moving a merchant to another shard

Use when one merchant is too big for the shard it hashes to. No downtime.

1. Copy the merchant's rows to the target shard: `merchants`, `orders`,
   `balances`, with `\copy ... WHERE merchant_id = <id>`.
2. Copy again to pick up rows changed since. Repeat until a pass copies fewer
   than 20 rows.
3. Point the merchant at the target:
   `INSERT INTO merchant_overrides (merchant_id, shard) VALUES (<id>, <shard>);`
   The API picks this up within a minute. No deploy is needed.
4. Check that new orders are appearing on the target.
5. Wait an hour, then delete the merchant's rows from the old shard.
