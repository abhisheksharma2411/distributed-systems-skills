---
name: write-durability-and-acknowledgement
description: Establishes what a successful write acknowledgement actually promises, how many copies exist, on which disks, and whether a crash or a failover inside the cluster can take it back, then sets producer, database and client options so acknowledged data survives the failures the system claims to tolerate, and so nothing upstream is acknowledged before the write behind it is durable. Use when setting Kafka acks, min.insync.replicas or unclean leader election, a MongoDB write concern, a Cassandra consistency level, Postgres synchronous_commit or synchronous replication, Redis persistence, or a client that buffers writes. Use when acknowledged data is missing after a broker restart, a primary failover, a crash or a killed process.
---

# Write Durability and Acknowledgement

## Overview

An acknowledgement is a claim about copies. "Written" can mean in the client library's buffer, in the leader's memory, in its page cache, flushed to its disk, or held by a majority of replicas. Every store's default sits somewhere on that list, usually earlier than the people relying on it assume. Replication factor says how many copies there will be eventually, not how many existed when the caller was told yes.

The loss is silent. Nothing fails at write time, and nothing reports it at failover. The data is simply not there, and the gap is found weeks later by a reconciliation, or by a customer holding a confirmation for an order that does not exist.

There is also a chain. Every hop acknowledges something upstream: an HTTP 201, a consumer's offset commit, a queue ack, a "saved" message. The chain is only as durable as the first acknowledgement sent before the write behind it was durable.

| Setting | What "success" means | What takes it back |
|---|---|---|
| Kafka producer `acks=1` | The partition leader has appended it | The leader fails before a follower copies it; the new leader never had it |
| `acks=all` with `min.insync.replicas=1` | Every replica currently in sync, which may be the leader alone | The same as `acks=1` whenever followers fall behind |
| `unclean.leader.election.enable=true` | | An out-of-sync replica is elected and the log is truncated to what it holds |
| MongoDB `w: 1` | The primary has applied it | The primary steps down before a majority has it; the write is rolled back into files under `rollback/` |
| Postgres, asynchronous standby, automatic failover | Committed and flushed on the primary | The promoted standby never received the last transactions |
| Postgres `synchronous_commit = off` | Committed; WAL flushed shortly afterwards | A crash of the primary, with no failover at all, loses up to three times `wal_writer_delay` (600 ms by default) |
| Redis defaults (snapshots, no AOF, asynchronous replicas) | In memory | A restart loses everything since the last snapshot; a promoted replica lacks what had not been copied |
| An async client call (`producer.produce()`, Java `send()`, async loggers, write-behind caches) | In this process's memory | The process is killed |

## When to Use

- Choosing or reviewing producer acks, write concerns, consistency levels, commit settings or persistence for data that is the only record of something
- Setting replication factor, minimum in-sync replicas, synchronous replication or automatic failover inside one cluster
- Writing code that acknowledges upstream (an HTTP response, an offset commit, a message ack) after writing downstream
- Keeping anything a retry depends on, such as dedup keys, locks or balances, in Redis or another in-memory store
- Investigating acknowledged data missing after a broker restart, a primary failover, a crash or a killed process

**NOT for:**
- Promoting a secondary region and the lag threshold that decides it — see `multi-region-and-replication-lag`. This skill decides what an acknowledgement means inside one cluster, before any failover happens
- Reading your own write back from a replica — also `multi-region-and-replication-lag`
- When a consumer acknowledges a message relative to its side effect — see `queue-semantics-and-replay`. This skill covers whether the broker kept what it told the producer it had
- Flushing buffers during a planned shutdown — see `graceful-shutdown-and-draining`. This skill covers the crash, where there is no shutdown to hook into
- Writing a row and publishing an event atomically — see `distributed-data-consistency` for the outbox
- How dedup keys and locks work — see `idempotency-and-exactly-once` and `distributed-locking-and-leases`. Step 6 here says why a store that forgets on failover cannot hold them

## Process

### 1. Write down what each write must survive

For every write path, name what it is the only record of, and which failure it must survive: a process crash, the loss of a node or disk, the loss of a zone. A payment, a ledger entry, an order the customer has been told about and an outbox event must survive the loss of any one node with nothing lost. A metrics sample or a cache fill may be lost. Write the answer next to the configuration, because the configuration is where it gets quietly undone.

### 2. Read what "success" means from the settings actually deployed

Trace each write: client buffer, then leader memory, then leader disk, then replica memory, then replica disk. Read the effective settings, not the documentation's defaults: broker defaults and topic overrides, connection-string parameters (`?w=1`), per-session `SET`, and the defaults of the client version you actually run.

Defaults have moved. Kafka 3.0 producers default to `acks=all` with idempotence; MongoDB 5.0 defaults to `w: "majority"`. Older clients, explicit settings and configuration copied from somewhere else keep the old behaviour.

### 3. Kafka: acks=all, two in-sync copies, no unclean elections

```properties
# producer
acks=all
enable.idempotence=true

# topic, or broker default
replication.factor=3
min.insync.replicas=2
unclean.leader.election.enable=false
```

- `acks=all` waits for the in-sync replicas, and `min.insync.replicas=2` is what makes that at least two. With replication factor 3, writes continue with one broker down and nothing acknowledged is lost when a broker dies.
- When the in-sync set drops below the minimum, producers get `NotEnoughReplicas`. That is the system refusing a write it could lose. Alert on it; do not lower the setting to make it go away.
- Leave unclean leader election off. Turned on during an incident, it brings a partition back by electing a replica that is missing acknowledged messages, then truncates them. If you do it anyway, treat that partition's recent range as lost and reconcile it from the producer side.
- Idempotence is on by default since 3.0 unless a conflicting setting such as `acks=1` disables it. Without it, producer retries can duplicate and reorder records.
- Kafka acknowledges before `fsync` by default and relies on replication for durability, which is why the number of in-sync copies matters more than flush settings.

### 4. MongoDB and Cassandra: write and read at majority

- MongoDB: write with `w: "majority"` (journaled by default when `writeConcernMajorityJournalDefault` is true). A `w: 1` write acknowledged by a primary that steps down before replicating it is rolled back, and the documents land in files under `rollback/` that nothing reads. Check the connection string and collection-level options, not only the driver default.
- Read anything you act on with `readConcern: "majority"`, so you never act on a write that is later rolled back.
- Cassandra: a write at `ONE` (drivers commonly default to `LOCAL_ONE`) is acknowledged by one replica. Write and read at `QUORUM` or `LOCAL_QUORUM`, so that reads plus writes exceed the replication factor.

### 5. Postgres: a synchronous standby before automatic failover

- With asynchronous streaming replication, a promoted standby is missing whatever had not yet been sent. Automatic failover turns that into silent loss. Either run a synchronous standby (`synchronous_standby_names = 'ANY 1 (s1, s2)'`, or Patroni's `synchronous_mode: true`, with `synchronous_mode_strict` if stopping writes is better than losing them), or bound the loss with `maximum_lag_on_failover` and reconcile what is lost, deliberately.
- On managed services, know which replica you are promoting. An RDS Multi-AZ instance's standby is synchronous; a read replica promoted by hand is not.
- `synchronous_commit = off` loses committed transactions when the primary crashes, with no replica involved. Use it only for data that can be rebuilt, and never in a transaction whose commit is acknowledged to anyone.
- `fsync = off` and `full_page_writes = off` are for databases you are willing to delete.

### 6. Keep nothing a retry depends on in a store that forgets

Redis persists by snapshot by default (`save` rules, `appendonly no`) and replicates asynchronously, so a Sentinel or Cluster failover promotes a replica that may lack recent writes. `WAIT` narrows that window, but Redis's own documentation says it does not make Redis strongly consistent. That is fine for a cache.

It is not fine for idempotency keys, locks or balances. A dedup key that disappears on failover lets the next redelivery charge again, and the keys most likely to disappear are the most recent ones, which are exactly the ones a redelivery is looking for. Keep them in a store configured by steps 3 to 5, or run Redis with `appendonly yes` and `appendfsync always`, and still treat a failover as a loss event to reconcile.

### 7. Acknowledge upstream only after the write behind it is durable

Each acknowledgement must follow the durable write it promises, at the level step 1 set.

An async producer call returns before anything is sent. Wait for the delivery report before responding:

```python
# BAD: the 201 goes out while the event is still in this process's memory
producer.produce("orders", key=oid, value=body)
producer.poll(0)
return jsonify(id=oid), 201

# GOOD: respond only once the broker has it at acks=all, and fail if it does not
failed = []
producer.produce("orders", key=oid, value=body,
                 on_delivery=lambda err, msg: err and failed.append(err))
if producer.flush(timeout=5) or failed:
    raise PublishFailed(oid)
return jsonify(id=oid), 201
```

Flushing per request costs latency. Batching is fine if the response waits for its batch. Better still, write the event in the same transaction as the record (the outbox in `distributed-data-consistency`), so there is one durable write to wait for.

The same rule applies to a consumer: commit its offset after its own write is durable at the required level. A commit returned by a primary whose standby is asynchronous does not meet that level. It also applies to write-behind caches and async loggers used for anything that matters.

### 8. Prove it by killing things

Durability settings are invisible until something fails, so test them with a failure. Write a numbered sequence, `SIGKILL` the leader or primary (or power off its node) the moment acknowledgements arrive, let failover happen, read everything back, and compare with the list of acknowledged ids. Every acknowledged id must be there. Then do the same to the process doing the writing, not only to the server.

## Common Rationalizations

**"We have replication factor 3, we can't lose data."**
Replication factor is how many copies there will be. `acks=1` and `w: 1` acknowledge when there is one.

**"acks=1 is much faster."**
Measure it. The difference is one round trip to a follower, usually a millisecond or two inside a region. Compare that with reconciling lost orders by hand.

**"Failover is automatic, so we're covered."**
Automatic failover onto an asynchronous replica automates the loss and makes it silent.

**"We only turned on unclean leader election for the incident."**
Then everything acknowledged on that partition after the elected replica fell out of sync was truncated, and nothing will list which records.

**"Redis is replicated."**
Asynchronously. The replica that takes over lacks whatever had not been copied, and dedup keys are exactly the recent writes.

**"synchronous_commit=off only risks a fraction of a second."**
On every crash, of committed money movements you have already told someone about.

**"The client library handles delivery."**
It retries in the background and reports failures to a callback nobody registered.

## Red Flags

- `acks=1` or `acks=0`, or `enable.idempotence=false`, on a producer of business events
- `min.insync.replicas=1`, or a replication factor below 3, for data that matters
- `unclean.leader.election.enable=true` on any topic, especially one left over from an incident
- `w=1`, `w: 1`, `journal=false` or `j: false` in a MongoDB connection string or collection options
- Cassandra writes at `ONE` or `LOCAL_ONE` for records that are the only copy
- Automatic failover onto an asynchronous standby for a ledger or orders database, or a large `maximum_lag_on_failover`
- `synchronous_commit = off`, including `SET LOCAL`, on writes that are acknowledged upstream; `fsync = off` anywhere outside tests
- Redis with `appendonly no` holding dedup keys, locks or balances
- `produce()` or `send()` with no delivery check, followed directly by a success response
- Consumer offsets committed before, or regardless of, the durability of the write they represent
- A design document that answers "can we lose data?" with a replication factor

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **Kill the leader after the acknowledgement.** Produce numbered messages, record every acknowledged one, `SIGKILL` the partition leader, wait for a new leader, and consume the partition. Assert every acknowledged message is present. Fails with `acks=1`.
2. **A shrunken in-sync set refuses writes.** Stop followers until only the leader is in sync. Assert the producer gets `NotEnoughReplicas` rather than success. Fails with `min.insync.replicas=1`.
3. **Settings are checked in CI.** Read producer and topic configuration, connection strings and database parameters for the paths named in step 1. Fail on `acks` other than `all`, `min.insync.replicas` below 2, unclean election enabled, a write concern below majority, `synchronous_commit` off, or a Redis without AOF holding keys a retry depends on.
4. **A primary failover keeps acknowledged commits.** Commit numbered rows, kill the primary as each commit returns, let failover promote the standby, and assert every committed row is present. Fails with an asynchronous standby.
5. **A killed writer loses nothing it acknowledged.** `SIGKILL` the API process during a burst of requests. Assert every id that received a 201 is in the topic. Fails when the response is sent before delivery is confirmed.
6. **An offset never runs ahead of its durable write.** Kill the consumer and the database primary between the write and the next poll, and assert no message is skipped after recovery.
7. **Dedup survives a failover of its store.** Record a dedup key, fail over the store that holds it, redeliver the message, and assert the effect does not run a second time.
