---
name: event-sourcing-and-projections
description: Builds and reviews event-sourced aggregates and the projections read from them, so a concurrent append, a projector restart or a full rebuild cannot double-count, skip or rewrite history. Use when appending to an aggregate stream, writing a projection or read model, or rebuilding one from the start. Use when a read model disagrees with replaying its events, or when changing the shape of an event type that is already stored.
---

# Event Sourcing and Projections

## Overview

In an event-sourced system the events are the record and everything else is derived. An aggregate's state is a fold over its stream. A read model is a fold over many streams, kept up to date by a projector that follows the store. Both folds can be rerun from the beginning, and that is the property the whole design rests on.

Most event-sourcing defects break exactly that property, and none of them show up in a test that appends a few events and reads them back:

| Defect | How it shows up |
|---|---|
| Append without an expected version | Two commands both pass a check against the same state; a member redeems twice and goes negative |
| Checkpoint saved apart from the read-model write | A projector restart re-applies the last batch; balances drift up after every deploy |
| Following a global position that commits out of order | Events under peak load are skipped forever, with no error |
| Side effects inside a projection | A rebuild re-sends every email and webhook in the stream's history |
| Rebuilding in place | The read side shows zeros, then partial numbers, until the replay catches up |
| `apply` reading current config or current state elsewhere | A rebuild produces different history than the original run did |
| Changing what a stored field means | Old events are reinterpreted under the new meaning |
| Snapshots with no fold version | The snapshot keeps the old fold's answer after the fold is fixed |

This skill covers those: the append, the projector, the rebuild, event evolution and snapshots. Publishing events to other services and consuming them from a broker belong to other skills, listed below.

## When to Use

- Writing a command handler that loads an aggregate, decides, and appends
- Writing or reviewing a projection, a read model, or the projector loop that follows the store
- Planning a projection rebuild, or a new read model built from existing history
- Changing an event type that already has stored instances: a renamed field, a new required field, a changed unit
- Adding snapshots to a slow aggregate load
- A read model that disagrees with what replaying its events gives

**NOT for:**
- Getting an event out of the service that wrote it, or the dual write between a database and a broker — see `distributed-data-consistency`
- Consuming events from Kafka, SQS or another broker: ack placement, poison messages, DLQ replay — see `queue-semantics-and-replay`
- Making the side effect an event triggers (an email, a charge) happen once — see `idempotency-and-exactly-once`. This skill moves the side effect out of the projection; that one makes it safe
- Workflow code that an engine replays from its own history (Temporal, Durable Functions), and changing it while workflows run — see `durable-workflows-and-replay`
- A schema change on an ordinary table, including the read-model table itself — see `data-migration-and-backfill`
- Ledger invariants for the balances an event stream records — see `money-movement-correctness`
- The same late-commit gap on an ordinary table polled by `updated_at` or an id, and paging through a list that is being written — see `pagination-and-incremental-sync`

## Process

### 1. Append with the version you decided on

A command loads the aggregate at version N, checks a rule, and appends. The append has to say "only if the stream is still at N". Otherwise two commands that both loaded N both pass the check, and both append.

```python
# Wrong: the version is recomputed at append time, so the check was made
# against state that may no longer be current. A unique index on
# (stream_id, version) does not help: the second writer just gets N+2.
last = tx.fetch_value("SELECT MAX(version) FROM events WHERE stream_id = %s", stream)
tx.execute("INSERT ... VALUES (%s, %s, ...)", stream, last + 1)

# Right: the version the decision was made at travels with the append.
def append(stream, events, expected_version):
    for i, e in enumerate(events, start=1):
        tx.execute("INSERT INTO events (stream_id, version, ...) VALUES (%s, %s, ...)",
                   stream, expected_version + i)   # UNIQUE (stream_id, version) rejects the loser
```

On a conflict, reload and decide again. Do not retry the append with a fresh version, which is the same bug one layer up. Stores with a native API take the expected version as a parameter (`expectedRevision`, `expected_version`). Passing their "any" value turns the check off.

### 2. Commit the checkpoint with the read-model write

A projector applies events and records how far it got. If those are two commits, a crash between them re-applies everything since the last checkpoint. With `points = points + x` that is a double count, and it happens on every deploy.

```python
# Right: one transaction for the batch and its checkpoint.
with pg.transaction() as tx:
    for event in batch:
        apply(tx, event)
    tx.execute("UPDATE projection_checkpoints SET position = %s WHERE name = %s",
               batch[-1].position, NAME)
```

When the read model lives somewhere that cannot share the checkpoint's transaction (a search index, a cache), make each write idempotent by position instead: store the last applied stream version on the row and only apply when it is higher.

```sql
UPDATE member_balances SET points = points + :delta, last_version = :v
WHERE member_id = :m AND last_version < :v;
```

### 3. Know which order you actually have

A stream is ordered by its version. Order across streams is whatever the store guarantees, and a sequence column is weaker than it looks. With a `BIGSERIAL` or `IDENTITY` global position, a transaction takes its number when it inserts and becomes visible when it commits. Under concurrent writers, position 1001 can commit after 1002. A projector that reads `WHERE position > 1000` while 1001 is still uncommitted moves its checkpoint to 1002, and 1001 is never read. There is no error. The event is in the table and missing from the read model.

Ways out, roughly best first:

- Use a store whose global position is assigned at commit (EventStoreDB's commit position, or a single writer that assigns positions).
- Read only up to a safe position: stop at the first gap and wait for it to fill or age out. A gap older than the longest transaction is a rolled-back insert and can be skipped.
- Give up global order and project per stream, using step 2's per-row version.

Never sort by a timestamp to get order. Two hosts' clocks disagree (see `clock-and-time-correctness`).

### 4. Keep side effects out of projections

A projection is something you will rebuild. A rebuild replays every event ever written. If the projection sends an email, calls a webhook, or charges a card, the rebuild does all of it again, for the entire history.

Put effects in a separate subscriber (a reactor or process manager) with its own checkpoint, and key each effect on the event id so a replay finds it already done (`idempotency-and-exactly-once`). A rebuild of the read model then never touches the reactor. The event store is not a queue: following it gives you every event, in order, as often as you ask. That is what makes a rebuild possible, and why nothing in a projection may assume it sees an event once.

### 5. Rebuild beside, then switch

Never rebuild by truncating the live read model and resetting its checkpoint. Readers see zeros, then partial numbers, until the replay catches up, which for a large store is hours.

1. Create the new read model under a new name (`member_balances_v2`) with its own checkpoint at 0.
2. Run the new projector until it is within seconds of the head.
3. Compare v1 and v2 for a sample of keys. Any difference should be one the fix explains.
4. Switch reads to v2. Keep v1 until you trust v2, then drop it.

A rebuild is only a rebuild if the fold is deterministic. `apply` must read only the event: never `now()`, never current config, never another service's current state. If the earn rate changed in March, the event has to carry the points it earned, or the rate in force when it was written. Otherwise a rebuild recomputes March under today's rate and changes the past.

### 6. Evolve events without rewriting them

A stored event is a fact about what happened, and it is read by every future version of the code. Rules:

- **Never change what an existing field means.** Dollars to cents, gross to net, points to spend: add a new field or a new event version.
- **Version the event type**, and upcast old versions to the current shape at read time, in one place, before `apply` sees them. `apply` handles one shape.
- **A new required field needs a stated default for old events**, chosen on purpose and written in the upcaster.
- **Do not `UPDATE` the events table to fix history.** It breaks every consumer that already read the old value, every rebuild done before the update, and the audit trail. Correct with a new event (`PointsAdjusted`) that says what changed and why.

Keep one stored example of every event version as a test fixture, and load them all in CI. An event type nobody can deserialize is found when someone rebuilds, which is the worst time to find it.

### 7. Treat snapshots as a cache of a fold

A snapshot is the fold's result at version N. It is only valid for the fold that produced it. Store the fold's version with it, and ignore snapshots whose fold version is not current. Otherwise fixing `apply` fixes every aggregate except the ones loaded through a snapshot, which keep the old answer forever.

Check snapshots now and then: for a sample, fold the full stream and compare with the snapshot. A mismatch means the fold changed without its version changing.

### 8. Check the read model against the events

A projection can be wrong for months with every request succeeding. For a sample of keys, fold their events directly and compare with the read model. Alert on any difference, and on projector lag measured as the age of the newest unapplied event (see `observability-for-correctness`).

## Common Rationalizations

**"The events are the source of truth, so the read model can always be rebuilt."**
Only if the fold is deterministic, the projection has no side effects, and every stored event version still deserializes. Each of those is usually false the first time anyone actually rebuilds.

**"We have a unique index on (stream_id, version), so concurrent writes are safe."**
The index rejects two writers claiming the same version. It does nothing when each computes its version at append time, because the second gets N+2. The check has to compare against the version the decision was made at.

**"`global_position` is a sequence, so it only goes up."**
It goes up in insert order. Readers see commit order. Under concurrency those differ, and a checkpoint past a gap skips the event in it.

**"Re-applying a few events after a restart is harmless."**
For a projection that sets state from the event, yes. For one that adds (`points + x`, `count + 1`), every restart is a double count. Most balance projections add.

**"It's easier to fix the old events in place."**
It is easier until a consumer that already read them disagrees with a rebuild done afterwards, and nobody can tell which version of history a number came from.

**"Snapshots are just an optimisation."**
They are an optimisation that keeps returning the old answer after the logic changes. Without a fold version they turn a fixed bug into a permanent one for the aggregates they cover.

## Red Flags

- An append that computes the next version inside the append, or passes an "any version" flag
- A command handler that checks a rule and appends with no expected version
- A projector that commits the checkpoint in a different transaction from the read-model update
- `points = points + ...` or `count = count + 1` in a projection with no per-row version guard
- `WHERE global_position > :checkpoint` over a sequence or identity column with concurrent writers
- `send_email`, an HTTP call, or a payment call inside a projection handler
- A rebuild that starts with `TRUNCATE` or `DELETE FROM` on the table readers use
- `settings.`, `config.`, `now()` or a lookup of another service inside `apply`
- `UPDATE events SET` anywhere outside a test
- A snapshot table with no column saying which version of the fold wrote it
- An event type whose field changed units or meaning with no new version

## Verification

Each of these fails when the corresponding logic is removed. If you cannot point at one, that logic is undefended.

1. **Concurrent commands.** Load the same aggregate twice, decide on both, append both. Assert exactly one append succeeds and the other raises a version conflict.
2. **Projector restart.** Apply a batch, kill the projector after the read-model writes and before anything else, restart. Assert every balance equals the fold of its events.
3. **Out-of-order commit.** Open transaction A and insert (takes position 1001), insert and commit B (1002), run the projector, then commit A. Assert the read model includes A's event after the next projector pass.
4. **Rebuild has no side effects.** Rebuild a projection over a stream that contains effect-triggering events. Assert zero emails, webhooks or provider calls.
5. **Rebuild is deterministic.** Rebuild twice with different config values (the earn rate) and different clocks. Assert identical read models.
6. **Rebuild beside.** During a rebuild, assert the live read model keeps serving its previous values.
7. **Every stored version loads.** Deserialize one stored example of every version of every event type through the upcasters, in CI.
8. **Stale snapshot.** Change the fold version, load an aggregate that has a snapshot. Assert the snapshot is ignored and the state equals a full fold.
