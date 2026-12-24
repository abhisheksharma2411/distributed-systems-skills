---
name: sharding-and-resharding
description: Splits a dataset across databases by a shard key, and moves data between shards later, without sending a request to the wrong shard, losing acknowledged writes during a move, or quietly giving up the uniqueness and transactions one database used to enforce. Covers choosing the shard key, a stable routing function with fixed logical buckets instead of hash modulo the shard count, ids and unique values that stay unique across shards, operations and reports that touch several shards, a fenced bucket move with stale routers still running, hot tenants, and checking that every row lives on exactly one shard. Use when designing a shard key, writing a shard router, or planning to add, split or rebalance shards. Use when rows went missing after a shard was added or a tenant was moved, two services disagree about which shard holds a customer, ids or emails turn up twice across shards, or one shard is far busier than the others.
---

# Sharding and Resharding

## Overview

One database gives you things nobody wrote down: a unique index covers every row, a transaction covers any two rows, `ORDER BY ... LIMIT` sees the whole table, and there is one place a row can be. Sharding takes all of them away on the same day, and none of the code that relied on them fails to compile.

The first shard layout usually works. The losses come later, when it changes. Every process holds its own idea of which shard owns a key, in a constant or a cached map, and they do not all change their mind at once. While they disagree, a write goes to a shard that no longer owns the row, commits, and is acknowledged. Then the old copy is deleted.

So two rules carry this skill. **Routing is data, not arithmetic on the shard count.** And **the shard decides whether it owns a key, inside the transaction that writes it**, because the router's opinion is always a little out of date.

| Assumption | What happens |
|---|---|
| "`hash(key) % 4` is a fine router" | Changing 4 to 5 moves about 80% of the keys, and in Python `hash()` of a string differs between processes |
| "There's a unique index on email" | One per shard. The same email is accepted once on each |
| "`bigserial` gives us unique ids" | Each shard counts from 1 |
| "We copied the data, caught up, then switched the map" | Routers with a cached map keep writing to the old shard, and those writes are acknowledged and lost |
| "Push the `LIMIT` and `OFFSET` down to each shard" | Page two skips rows |
| "Adding shards fixes the hot shard" | Not when one tenant is the heat. A single key cannot be split by adding shards |

## When to Use

- Choosing a shard key for a new or a growing table, or deciding whether to shard at all
- Writing or reviewing a shard router, in one service or in several languages
- Adding a shard, splitting one, or moving a tenant to another
- Rows that "disappeared" after a shard was added, a rollback, or a tenant move
- The same id, email or order number on two shards
- Totals across shards that are sometimes wrong, or list pages that skip rows
- One shard at its limit while the rest are idle

**NOT for:**
- Copies of the same data in several places, lag, failover and active-active writes — see `multi-region-and-replication-lag`. Shards hold different rows; replicas hold the same ones
- Backfilling a column or changing a table's shape in place — see `data-migration-and-backfill`. Its batching and verification apply to step 6's copy
- Designing the saga or outbox for a change that spans shards — see `distributed-data-consistency`. Step 4 says when you need one
- One busy row, or lock waits inside a shard — see `lock-contention-and-deadlocks`
- Running the log-based stream that keeps a large move caught up — see `change-data-capture-and-replication-slots`
- Fencing tokens and leases in general — see `distributed-locking-and-leases`
- A fan-out where some shards answer and some fail — see `partial-failure-in-batch-operations`

## Process

### 1. Decide whether to shard, then choose the key from the transactions

Sharding is hard to undo. First rule out the cheaper moves: a bigger machine, moving one large table to its own database, archiving old rows, or partitioning inside one server. Partitioning keeps cross-partition transactions, but not everything: on Postgres 16, a unique constraint that leaves out the partition key is refused with `unique constraint on partitioned table must include all partitioning columns`.

If you still need it, list the transactions and the queries, in that order:

- **Which rows must change together?** They need the same shard key. For a commerce system that is usually the merchant or the customer, not the order id. A key that spreads perfectly and splits every transaction in two is the wrong key.
- **Which queries run constantly?** They should carry the key. A query without it goes to every shard.
- **How large is the largest key?** Measure rows and requests for the top ten tenants. If one is already a third of the traffic, step 7 is part of the design.
- **Can the key change?** If a row's key is edited, the row has to move. Pick something immutable.
- **Not time alone.** With the date as the key, every insert goes to the newest shard.

### 2. Route through fixed logical buckets

Hash the key into a fixed number of buckets, many more than you will ever have shards (1 024 or 4 096), and keep a map from bucket to shard as data.

```python
BUCKETS = 1024                                  # never changes

def bucket_for(merchant_id: str) -> int:
    digest = hashlib.sha256(merchant_id.encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big") % BUCKETS

def shard_for(merchant_id: str) -> str:
    return shard_map.owner(bucket_for(merchant_id))   # cached; step 6 makes that safe
```

Growing from 4 shards to 5 with 100 000 keys, `hash % N` moved 79 877 of them. With 1 024 buckets, reassigning 204 buckets to the new shard moved 20 035, which is the fifth it should hold, and the other keys did not notice.

Get the hash itself right, because every service has to agree:

- **Specify it, bytes included,** and share test vectors between languages. In 10 000 keys, CRC32 in Python and `hashtext` in Postgres chose the same one of four shards for 2 498, which is chance.
- **Never use a language's built-in hash.** Python randomises `hash()` for strings per process. Two processes agreed on 2 524 of 10 000 keys.
- **Watch the sign.** `hashtext()` returns a signed integer and `%` keeps the sign in Postgres, Java, Go and C. In the same test `hashtext(key) % 4` gave seven different "shards", from -3 to 3, and 3 727 keys got a negative one.
- **Normalise before hashing.** `"42"`, `42` and `" 42"` are three shards.

Put the map in one place with a version. Consistent hashing also moves few keys, but you cannot move one chosen bucket with it, and step 7 needs that.

### 3. Rebuild the uniqueness you lost

A unique index covers one shard. Eight simultaneous signups with one email, on four shards that each had `UNIQUE (email)`, were accepted four times. A `SELECT` on every shard first does not fix it; that is a race.

- **Ids:** generate them so that shards cannot collide: UUIDv7, or a 64-bit id with a shard or node part. With a `bigserial` on each of four shards, 1 000 orders had 250 distinct ids. It goes unnoticed until rows from two shards meet, in a warehouse merge, a cache key or an event stream.
- **Put the bucket in the id** when requests often arrive with only the order id. It must be the bucket, never the shard, since the shard will change.
- **Globally unique values** (email, username, external reference): a separate table sharded by that value, `claims(value PRIMARY KEY, owner_id, state)`. Claim there first as `pending`, create the row on its own shard, then confirm the claim. A sweeper resolves pending claims older than a few minutes by looking for the row. Where uniqueness only matters inside a tenant, make the constraint `(merchant_id, value)` and one shard enforces it.
- **Foreign keys** stop at the shard. Copy small reference tables to every shard, and reconcile the references that cross (step 8).

### 4. Treat an operation on two shards as two operations

Two commits on two shards are not atomic, and a crash between them leaves half. Prefer to avoid it: if it is frequent, step 1's key is wrong. Otherwise use a saga or an outbox with idempotent steps, and record money in flight as its own entry so that each shard balances by itself.

Two-phase commit is available and has a price. In Postgres, `PREPARE TRANSACTION` fails by default (`prepared transactions are disabled`, as `max_prepared_transactions` is 0). Once it is on, a prepared transaction whose coordinator died keeps its locks. In a test it was still there after a server restart, and an update of the same row timed out on its lock. If you use it, alert on the age of `pg_prepared_xacts` and make sure something finishes them.

**Reads across shards have no common snapshot.** With four writers moving money between 400 accounts on four shards, 463 of 500 grand totals were wrong while they ran, and the total at rest was exact. Do not page on a cross-shard sum taken from live data. Compare per-shard ledgers up to a closed cut-off.

### 5. Make queries without the key a deliberate choice

- **Paging:** each shard must return its first `offset + limit` rows, and the merge takes the page from them. Pushing `LIMIT 10 OFFSET 10` to each of four shards, page two of orders 989 to 980 came back as 959 to 950. Better, use a keyset cursor (`pagination-and-incremental-sync`), which each shard can apply by itself. The order needs a tie-breaker that is unique across shards.
- **Aggregates:** add up sums and counts. Never average averages, or add up distinct counts.
- **Latency:** a fan-out is as slow as its slowest shard. If each shard is slow 1% of the time, 15% of queries over 16 shards are slow, and 47% over 64.
- **A shard that does not answer:** decide whether that is an error or a page marked incomplete. Returning the rest as if it were everything is the wrong answer.
- **Frequent ones** deserve a lookup table or a second copy keyed the other way, fed from the log and allowed to lag.

### 6. Move a bucket with a fence on the old owner

Routers cache the map, so after a switch some still send writes to the old shard. A shorter cache lifetime narrows that window and never closes it. The old shard has to refuse.

Each shard keeps the buckets it owns, and every write checks in its own transaction:

```sql
BEGIN;
SELECT 1 FROM bucket_owner WHERE bucket = :b AND state = 'owned' FOR SHARE;
-- no row: roll back, refresh the map, retry on the shard it names
UPDATE balances SET amount = amount + :x WHERE account_id = :id;
COMMIT;
```

Then, for each bucket:

1. Mark it `receiving` on the target, copy it in batches, and keep catching up until the delta is small.
2. On the source, `UPDATE bucket_owner SET state = 'moved'`. It waits for the writes that hold `FOR SHARE`, and every later write is refused. The bucket is now read-only.
3. Copy the last delta and compare counts and checksums.
4. Mark the bucket `owned` on the target, then change the map.
5. Keep the source rows until step 8 has passed and a backup has been taken, then delete them.

Moving 2 000 rows while eight writers ran, with a map cached for two seconds:

| Method | Acknowledged writes lost, two runs |
|---|---|
| Copy, then change the map | 380 and 424 |
| Copy, catch up five times, then change the map | 462 and 248 |
| With the fence | 0 and 0 |

Catching up did not help, because most of the losses come after the switch. With the fence, 24 and 31 writes were refused before the routers refreshed, and the bucket could not be written for 3.6 s and 0.2 s. That pause depends on the size of the last delta, so wait for a small one.

- **Never have two owners.** If the move stops between 2 and 4, the bucket has no writer: visible and recoverable. Two owners is silent.
- **Every writer goes through the check:** jobs, admin scripts, and queue consumers holding messages from before the move.
- **Reads need a rule as well.** A stale router reads the old copy after the switch. Check ownership on reads that must be current.
- **Rolling back after 4 is another move,** in the other direction. Pointing the map back loses what the target has accepted.
- If an earlier `% N` change already went wrong, find the rows on the wrong shard (step 8) before moving anything else.

### 7. Plan for the tenant that does not fit

Hashing spreads keys, not load. One merchant with a third of the traffic puts a third of the traffic on one shard, however many there are. Because the map is data, you can give that tenant's bucket a shard of its own, but only if nothing else shares it, so allow an override by tenant ahead of the bucket lookup.

When one tenant outgrows a machine, split it by a second key (`merchant_id`, `order_id % 16`) for that tenant only, and accept that its queries become step 5's. Watch rows, writes and CPU per bucket, not only per shard, or you will know that a shard is hot and not which bucket to move.

### 8. Check where every row lives

Nothing in the databases knows about the layout, so check it on a schedule:

- **Placement:** on every shard, compute each row's bucket and compare it with the map. Any row that is not owned there is a leftover copy or a lost write.
- **Exactly one owner:** every bucket is `owned` on one shard, and it is the one the map names.
- **Across shards:** duplicate ids, duplicate unique values, references to rows that do not exist, and transfers with one half.
- **Schema:** every shard is on the same version. A migration runs once per shard and can fail on the eleventh, so deploys must tolerate both shapes.
- **Backups:** each shard is backed up at its own moment. Restoring one takes it back in time against the others and against the map. Rehearse that.

## Common Rationalizations

**"We'll never need more than four shards."**
Then buckets cost you one lookup. Without them, a fifth shard moves 80% of the data.

**"The map only takes a few seconds to propagate."**
If the bucket takes 100 writes a second, that is up to a few hundred acknowledged writes on the wrong shard.

**"We'll do it at night, there's hardly any traffic."**
Then you lose hardly any payments. The fence is one row and one `SELECT`.

**"We check all the shards for the email before inserting."**
So does the other request, at the same moment.

**"The library handles routing."**
In the services that use it. Look for the job, the script and the dashboard with a connection string of their own.

**"Consistent hashing solves resharding."**
It limits how many keys move. It says nothing about writes that arrive during the move.

**"The totals are only off for a moment."**
That is true of a read during transfers and also of a lost half. Only a check at a closed cut-off tells them apart.

## Red Flags

- `% SHARD_COUNT`, or a shard count in an environment variable
- `hash()`, `hashCode()` or `hashtext()` in a routing function
- Two implementations of the router with no shared test vectors
- A runbook that changes the map and never stops writes on the old shard
- The source copy deleted on the day of the move
- `SERIAL` or `AUTO_INCREMENT` ids on a sharded table that feeds a warehouse, cache or topic
- A comment saying a column is unique, on a table sharded by another one
- Two shard connections in one function, committed one after the other
- `LIMIT` and `OFFSET` passed unchanged to every shard
- Metrics per shard and none per tenant or bucket
- Nobody can say how many rows are on a shard that does not own them

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **Routers agree.** Run one file of test vectors through every implementation, in separate processes. Include non-ASCII ids and ids whose hash is negative as a signed integer. Fails with a built-in hash.
2. **Adding a shard moves its share.** Compute owners before and after for 100 000 keys. Assert that about 1/N moved and none moved between existing shards. Fails with modulo.
3. **A move under load loses nothing.** Move a bucket while writers with a deliberately stale map run, then compare acknowledged writes with the target. Remove the ownership check and assert that the test fails.
4. **A move that dies is safe.** Kill it after each step. Assert that there is never more than one owner and that running it again finishes the move.
5. **Uniqueness holds across shards.** Send the same email at once for owners on different shards. Assert one success.
6. **A crash between two shards is repaired.** Kill the process after the first commit. Assert that the transfer completes or is reversed, once.
7. **Pages are complete.** Walk every page of a cross-shard list and compare it with the full set. Assert no gaps and no repeats.
8. **The placement check finds a stray.** Insert a row on the wrong shard and assert that the scheduled check reports it.
