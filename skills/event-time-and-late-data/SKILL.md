---
name: event-time-and-late-data
description: Keeps hourly totals, daily reports and streaming windows right when events arrive minutes or days after they happened. Covers choosing between event time and arrival time, SQL rollups that pick rows by arrival and recompute the hours those rows belong to, watermarks and what they do not promise, allowed lateness and where a late element goes in Flink, Beam, Kafka Streams and Spark, idle partitions that hold every window open, one device with a clock in the future, corrections that reach downstream tables, periods that close, day boundaries in local time zones, and replays. Use when writing or reviewing an aggregation by hour or day, a windowed stream job, or a backfill of one. Use when a rollup is a few percent below the raw rows, a window never fires, or a closed month changed after it was reported.
---

# Event Time and Late Data

## Overview

An event has two times: when it happened and when you received it. A phone in a tunnel, a store with no network or a partner's nightly file puts hours between them. A report about Tuesday is about the first time. Your job only ever sees the second.

Almost every aggregation gets this wrong in the same quiet way. It asks for "the last hour" by the time in the event, computes a total, and never looks at that hour again. What arrives later is stored, visible in the raw table, and missing from the total for good. Nothing fails. The number is a few percent low, more on the days when something was broken.

So two rules carry this skill. **Pick rows by when they arrived, and put them where they happened.** And **a total is provisional until you say it is final, and you decide what happens to whatever comes after.**

| Assumption | What happens |
|---|---|
| "We process the last hour every hour" | Rows for that hour that arrive later are never counted |
| "We wait an extra hour, to be safe" | The loss gets smaller and does not stop |
| "The watermark passed, so the window is complete" | A watermark is an estimate. By default the rest is dropped without an error |
| "The newest event tells us how far we are" | One device with a wrong clock moves everybody into next year |
| "The window will fire when it is over" | Not while one input is quiet |
| "The corrected total replaces the old one" | Only if the sink overwrites. An insert adds them up |
| "A day is 24 hours" | In New York, 23 on 8 March 2026 and 25 on 1 November |

## When to Use

- Writing or reviewing a rollup, report or bill by hour, day or month over events that come from devices, browsers, partners or other services
- Writing or reviewing a windowed job in Flink, Beam, Kafka Streams or Spark
- A total is lower than the raw rows say, and running the job again changes nothing
- Windows that never fire, or that all fire at once
- A stream and a batch job that disagree about the same day
- Replaying a topic or backfilling a rollup
- A number changed after it was reported, or can't be changed and is wrong

**NOT for:**
- Questions about arrival: queue delay, load on a service, a rate limit, "what did we receive today". Arrival time is right, every row has one, and nothing is ever late (step 1)
- Copying changed rows to another system by `updated_at`, and rows that become visible late because their transaction committed late — see `pagination-and-incremental-sync`. Step 3 needs its overlap
- Making a scheduled job run once for each period, and catching up on missed runs — see `scheduled-jobs-and-distributed-cron`
- Leases, durations and which clock to trust — see `clock-and-time-correctness`
- Where to ack, and replaying a dead-letter queue — see `queue-semantics-and-replay`
- Rebuilding a read model from its events — see `event-sourcing-and-projections`

## Process

### 1. Decide which time the answer is about

Store both: `occurred_at` from the source, and `received_at` from your own database's clock. Never overwrite the first with the second. For each number, write down which one it uses:

| Question | Time |
|---|---|
| Sales on Tuesday, usage to bill, sessions, "how many were online at 14:00" | When it happened |
| Requests per second, queue delay, storage growth, rows loaded last night | When it arrived |
| "What did we know on 1 December?", an audit | Both |

If arrival time answers the question, use it and stop here. Everything below costs something.

### 2. Measure how late your data is

```sql
SELECT percentile_disc(ARRAY[0.5, 0.95, 0.99, 0.999, 1])
         WITHIN GROUP (ORDER BY received_at - occurred_at)
FROM events WHERE received_at > now() - interval '30 days';
```

Do it for each source, not for all together. The tail matters more than the median, and it often comes from one client version, one region or one partner. Look for negative values too: those are clocks in the future (step 4).

### 3. In SQL, choose rows by arrival and recompute the hours they belong to

```sql
WITH touched AS (
    SELECT DISTINCT date_trunc('hour', occurred_at, 'UTC') AS hour
    FROM events
    WHERE received_at >= :last_run AND received_at < :this_run     -- by arrival
)
INSERT INTO hourly (hour, total)
SELECT t.hour, sum(e.amount)
FROM touched t
JOIN events e ON e.occurred_at >= t.hour AND e.occurred_at < t.hour + interval '1 hour'
GROUP BY t.hour
ON CONFLICT (hour) DO UPDATE SET total = excluded.total;           -- replace, never add
```

Measured on Postgres 16 with 100 000 events over four days, where 4% arrived up to 6 hours late and 1% up to 3 days. One run was repeated, as after a crash:

| Hourly job | Total | Wrong hours, of 96 |
|---|---|---|
| By event time, since the last run | 5.4% low | 96 |
| The same, one hour behind | 4.0% low | 96 |
| The same, six hours behind | 1.1% low | 96 |
| By arrival, added to the total | 1.0% high | 14 |
| By arrival, touched hours recomputed | exact | 0 |

- **Waiting longer is not the fix.** Every hour was still wrong with a six-hour margin, and every report was six hours old.
- **Adding late rows to the total works until a run is repeated.** Recomputing gives the same answer however often it runs.
- **Sum everything the hour holds now, not only what had arrived by `:this_run`.** With that limit, repeating one old run after newer ones put its old totals back, and 8 hours were too low. Without it, none were.
- **One run at a time.** Of two that overlap, the one that read first can write last. `scheduled-jobs-and-distributed-cron` covers that.
- **Read the last few minutes again on every run.** A row can commit after a later one was already read. `pagination-and-incremental-sync` has the details. Recomputing makes the repeat harmless.
- **The cost:** 12.8 hours were rewritten per run on average. Index both times. If one bucket is too big to recompute, use smaller buckets, not a shorter memory.
- Deletes and edits in the raw table count as arrivals too. They need a changed-at time or a record of their own.

### 4. Don't let one clock move everybody

One event dated 2031, in a job that continued from `max(occurred_at)`, meant that 10 795 of 100 001 events were ever read. In a stream, one of 20 devices with a clock one day ahead got 95% of everybody's events dropped as late.

- Never use the newest event time as your position. Keep the position in arrival time or offsets.
- Check each event on the way in: `occurred_at` later than `received_at` plus a few minutes is a broken clock. Set the event aside **before** the watermark is computed, count it, and tell somebody which device it is. With that check, the 95% went back to 2.8%, the share that was late anyway.
- Don't quietly replace the bad time with now. The total then looks right and is not.
- Set a limit for the past as well. A device that starts in 1970 opens windows and rewrites partitions from 1970.

### 5. In a stream, say where late elements go

A watermark says that no more events older than *t* are expected. It is a guess for almost every real source. The Dataflow paper lists both ways it fails: watermarks are "sometimes too fast", so there is late data behind them, and "sometimes too slow", because one slow item can hold back the whole pipeline ([Akidau et al., 2015](https://www.vldb.org/pvldb/vol8/p1792-Akidau.pdf), section 2.3).

What happens to an element behind it depends on the system **and the API**:

| System and API | By default |
|---|---|
| Flink 2.3, DataStream windows | Dropped. "By default, the allowed lateness is set to 0" ([docs](https://nightlies.apache.org/flink/flink-docs-release-2.3/docs/dev/datastream/operators/windows/)) |
| Flink 2.3, SQL window aggregation (`TUMBLE`) | Dropped as well, in our run. It gives "only a final result" ([docs](https://nightlies.apache.org/flink/flink-docs-release-2.3/docs/sql/reference/queries/window-agg/)) |
| Flink 2.3, SQL `GROUP BY` on a truncated time | Counted, and a corrected row is sent. State is kept for ever unless you set `table.exec.state.ttl` ([docs](https://nightlies.apache.org/flink/flink-docs-release-2.3/docs/dev/table/config/)) |
| Beam, default windowing and default trigger | "late data is discarded", because the allowed lateness is 0 ([guide](https://beam.apache.org/documentation/programming-guide/#default-trigger)) |
| Kafka Streams 4.4, `TimeWindows.ofSizeWithNoGrace` | Dropped. `ofSizeAndGrace` makes you pick a grace period ([Javadoc](https://kafka.apache.org/44/javadoc/org/apache/kafka/streams/kstream/TimeWindows.html)) |
| Spark 4.3 Structured Streaming, `withWatermark` | Data within the delay is guaranteed to count. Older data "is not guaranteed to be dropped; it may or may not get aggregated" ([guide](https://spark.apache.org/docs/4.3.0/streaming/apis-on-dataframes-and-datasets.html)) |

We ran the Flink rows on 2.3.1 with 144 000 events, of which 3% were 1 to 60 minutes late. The DataStream window and `TUMBLE` each counted 139 732, with no error. The plain `GROUP BY` counted all of them, in 287 880 change rows for 120 minutes. The other rows are from the documentation.

So for every window, decide three things and write them down:

1. **How far behind the watermark runs.** It delays every result by that much.
2. **How long a fired window can still change** (allowed lateness, grace). It costs state, and more than one result per window (step 7).
3. **Where the rest goes.** Never nowhere. In Flink, `sideOutputLateData` sends it to a stream of its own. In the run above, main and side output together were exactly 144 000. Store it, and let step 3's rollup correct the numbers.

### 6. Give every partition its own watermark, and handle the quiet ones

An operator with several inputs takes the lowest of their watermarks. That is right, and it has three consequences:

- **A quiet partition stops the clock.** With one of two Kafka partitions silent, no window fired in 12 seconds. With `withIdleness(2 s)`, 50 did. Flink's docs on idle sources say the same: the watermark "will be held back" ([docs](https://nightlies.apache.org/flink/flink-docs-release-2.3/docs/dev/datastream/event-time/generating_watermarks/)). In Flink SQL, `table.exec.source.idle-timeout` is 0 by default, so detection is off ([docs](https://nightlies.apache.org/flink/flink-docs-release-2.3/docs/dev/table/config/)). Idleness is a trade: when the partition wakes up with old data, that data is late.
- **Give the strategy to the source.** Flink then keeps one watermark for each Kafka partition. Assigned after a `map`, there is one for everything the subtask reads, and the partition that is read fastest makes the others late. Replaying the same 80 640 readings from 4 partitions dropped 8 802 that way, and none with the strategy in `fromSource`.
- **A partition far ahead fills the state** of everything downstream that waits for the slowest. Watermark alignment pauses the fast one.

### 7. Make corrections reach everyone downstream

With allowed lateness, a window fires again for each late element. Flink's docs call these "updated results of a previous computation", and say that you need to "take these duplicated results into account or deduplicate them". In our run, 120 windows fired 2 752 times. The last result for each was right. All of them added together were 22 times too high.

| Downstream | What it needs |
|---|---|
| A table keyed by window | An upsert on (key, window), so that the last result wins. Send a version or the firing number if results can overtake each other |
| An append-only log or file | Differences, or a retraction of the old value before the new one |
| A second aggregation (daily from hourly) | The same as step 3: find what changed, recompute it. Or a retraction, if the first one can move a row to another key |
| An alert, an email, an invoice | It can't be taken back. Send it once, from a result you call final (step 8) |

Follow the number to its last reader. A correction that stops at the hourly table leaves the daily one, the cached chart and the export wrong, and now they disagree with each other.

### 8. Decide when a period is final

Late data never ends, so finality is a decision:

- **Open:** recomputed freely, and shown as provisional.
- **Closed:** after a time taken from step 2's tail and the cost of being wrong. Keep the numbers that were reported, with the time they were computed.
- **After that:** a late event becomes a correction in the next open period that points at the old one. Invoices, payouts and published reports are never recomputed in place. `money-movement-correctness` has the ledger side.

If you must restate a closed period, write a new version, keep the old one, and tell those who used it.

### 9. Choose buckets that fit the days people live in

- Store instants in UTC, and compute the day in the reader's or the store's zone: `(occurred_at AT TIME ZONE tz)::date`. Say on the report which zone it is.
- **Local days can't always be built from UTC hours.** India is 5:30 ahead. Every day in Kolkata and Adelaide came out wrong when summed from UTC hours, and none in New York. Zones exist at 45 minutes too, so use 15-minute buckets, or go back to the raw rows.
- A local day has 23 or 25 hours twice a year where clocks change. Ask for `[start of day, start of next day)` in the zone, never for start plus 24 hours.

### 10. Replay with the same rules

- **Event time makes a replay possible.** Windows by processing time put two weeks of history into the minute you replayed it.
- **A replay is much more out of order than live traffic,** because partitions are read at different speeds. Step 6's watermark per partition matters most here. Compare the late count with the live job's before you trust the result.
- For SQL, recompute the range from the raw rows into a new table, compare, and switch. Emptying the live table first shows everyone zeros.
- Don't let a replay send alerts or change closed periods.
- Keep raw events for longer than the longest lateness plus the time it takes you to notice a bug.

### 11. Watch lateness, not only errors

Nothing in this skill's failures raises an error, so measure:

- **Late and dropped events per source,** as a count and a share. In Flink it is `numLateRecordsDropped` ([metrics](https://nightlies.apache.org/flink/flink-docs-release-2.3/docs/ops/metrics/)). Alert when the share rises.
- **Now minus the watermark,** per job. It grows when an input is idle or stuck, before anyone misses a window.
- **Percentiles of arrival minus event time,** per source, and how many events are from the future.
- **The rollup against the raw rows** for the last few closed periods, every day. This one finds the mistakes you did not think of.
- **How much changed after a period was first reported.** If it grows, close later or fix the source.

## What it costs

| Choice | You pay with |
|---|---|
| A watermark further behind | Every result is later by that much |
| Longer allowed lateness | State for every open window, and more corrections downstream |
| Recompute on arrival | Rewrites of old buckets (12.8 per run above), and downstream work for each |
| Smaller buckets | More rows: 15 minutes instead of an hour is four times as many |
| Closing late | Reports stay provisional for longer |
| None of this | A number that is a little low, by an amount nobody knows |

If the last row is acceptable, for example on a chart that only shows a trend, say so next to the chart and keep the simple job.

## Common Rationalizations

**"It's only a couple of percent."**
Of the average. The late events come from the same few customers, and theirs is not a couple of percent.

**"We run it again at night, that catches the rest."**
Only if the night run looks at old hours again. Most only look at yesterday.

**"The job is exactly-once."**
That is about not counting twice. A dropped late event is counted exactly zero times.

**"Flink handles late data."**
It lets you choose. The default is to drop it.

**"We set allowed lateness, so it's fixed."**
Then look at what the sink does with the second result.

**"Our events are never late."**
Run step 2's query. Then ask what happens on the day a partner's network is down.

**"The clocks are synchronised."**
Yours are. The event time is set by a device you do not own.

## Red Flags

- `WHERE occurred_at >= now() - interval '1 hour'`, or `BETWEEN :last_run AND :now` on the event's own time
- `max(occurred_at)` or `max(hour)` used as the place to continue from
- A fixed "wait 10 minutes" with no measurement next to it
- `total = total + excluded.total` in a job that can be repeated
- `WatermarkStrategy.noWatermarks()` at the source, and a strategy assigned further down
- A windowed job with no late output, no lateness metric and no idle timeout
- `allowedLateness` together with a sink that inserts
- An invoice or report that is computed again each time it is opened
- A daily table built from UTC hours for customers in several zones
- `+ interval '24 hours'` to get the next day
- Only one timestamp column, called `created_at` or `timestamp`

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **A late row is counted.** Run the job for an hour, then insert a row that belongs to that hour, and run it again. Assert that the hour changed. Fails when rows are chosen by event time.
2. **Running twice changes nothing.** Repeat every run, and one old run after newer ones, and compare the tables.
3. **The rollup equals the raw rows** after feeding events in arrival order with a realistic tail, one run at a time.
4. **A future clock harms only itself.** Send one event from next year, then normal ones. Assert that they are all counted and that the bad one is reported.
5. **Nothing disappears in the stream.** Counted plus late output equals the input. Fails when the side output is removed.
6. **A quiet partition doesn't stop the rest.** Keep one input silent and assert that windows fire on the others.
7. **A second firing replaces the first** in the real sink, and in the table built from it.
8. **A replay gives the same answer.** Replay a day from several partitions and compare with the first run.
9. **A closed period stays closed.** Insert a row for last month after it closed. Assert that the reported number is unchanged and that a correction exists.
10. **Local days.** Compare daily totals with the raw rows for a zone at a half hour, and for both days on which the clocks change.
