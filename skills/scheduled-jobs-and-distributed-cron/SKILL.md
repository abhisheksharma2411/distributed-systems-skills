---
name: scheduled-jobs-and-distributed-cron
description: Builds and reviews scheduled and recurring jobs so each scheduled period is processed exactly once, whether the schedule fires on several replicas, fires late, is missed during an outage, overlaps the previous run, or is re-run by hand. Use when adding a cron job, a Kubernetes CronJob, or an in-process scheduler such as APScheduler, Quartz, Sidekiq-cron or node-cron. Use when a nightly or hourly job ran twice, skipped a day, processed the wrong window, or was killed partway through.
---

# Scheduled Jobs and Distributed Cron

## Overview

A cron line on one machine answers a simple question: is it 02:00? Move it onto a fleet and the question the job actually needs answered changes: **has the work for this period been done?** Almost every scheduled-job incident comes from answering the first question when the second was the one that mattered.

The usual fix for "it ran on every replica" is a lock, and a lock answers a third question: is anyone running it right now? That stops two runs overlapping. It does not stop a run that starts after the first one finished and released the lock, a manual re-run the next morning, or a restart halfway through that begins again from the top. For those, the job needs a record of which periods are done, keyed on the period itself.

| Defect | How it shows up |
|---|---|
| Scheduler inside an app that runs on N replicas | N statements emailed, N reports generated, after a scale-up nobody connected to the job |
| A lock instead of a per-period record | A second run starts after the first released the lock, or the next morning by hand, and does it all again |
| The period computed from `now()` | A late or manual run processes the wrong day: one day twice, one day never |
| A window of "the last hour" from `now()` | A late start leaves a gap between windows, an early one an overlap |
| Overlap allowed by default | A run that outlasts its interval runs alongside the next one, over the same data |
| Restart from the top | A run killed partway (deploy, OOM, a raised error with retries) repeats the first half's effects |
| Missed runs fired all at once, or never | A catch-up storm after an outage, or a period silently skipped |
| A run recorded only when it succeeds | "Did not run" and "ran and found nothing" look the same, and nobody is paged |

## When to Use

- Adding or reviewing a cron entry, a Kubernetes `CronJob`, a cloud scheduler rule, or an in-process scheduler (APScheduler, Quartz, Sidekiq-cron, node-cron, Celery beat)
- Writing a nightly, hourly or month-end job that moves money, sends messages, or imports a file
- Deciding what happens to runs missed during an outage or a deploy
- Re-running a job by hand after it failed
- Investigating a job that ran twice, skipped a period, processed the wrong window, or stopped running with no error

**NOT for:**
- The lease, fencing token and lock backend themselves, when you have decided a scheduled job needs mutual exclusion — see `distributed-locking-and-leases`. This skill decides what the lock is for and what it cannot do
- A schedule written in local time that runs twice or not at all at a daylight-saving change, or comparing timestamps written on different hosts — see `clock-and-time-correctness`
- Making each item's side effect (a transfer, an email) safe to repeat — see `idempotency-and-exactly-once`. This skill keys the period and the item; that one makes the claim hold
- One-off backfills and data migrations — see `data-migration-and-backfill`
- Which alarms and heartbeats to build and how to route them — see `observability-for-correctness`. This skill says what a run must record so those alarms have something to read
- A batch provider call that reports per-item failures under a success status — see `partial-failure-in-batch-operations`

## Process

### 1. Find every place the schedule fires

Before changing a job, list everything that can start it. It is usually more than one.

- An in-process scheduler in a web or worker app fires once **per process**. Three API replicas with APScheduler means three runs; gunicorn with four workers per replica means twelve. This often goes unnoticed until someone scales the deployment for unrelated reasons.
- A Kubernetes `CronJob` creates a new Job per schedule, and its `concurrencyPolicy` defaults to `Allow`. The docs also say a CronJob can occasionally create two Jobs for one schedule, and ask that jobs be idempotent.
- Retries are runs. `restartPolicy: OnFailure` and `backoffLimit` on a Job, Celery `autoretry_for`, a systemd `Restart=` all start the work again from the top.
- People are runs. `kubectl create job --from=cronjob/...`, a "Run now" button, a script in the runbook.

Each of those is a way for the same period to be processed again. The rest of this skill makes that harmless rather than trying to make it impossible.

If the scheduler is inside an app that scales, move it out: a dedicated `CronJob`, a single scheduler process, or a scheduler with a shared job store and its own locking. Leader election for an in-process scheduler belongs to `distributed-locking-and-leases`, and it still does not replace step 2.

### 2. Name the period, and record it as done

Every run processes a period: a day, an hour, a month, a window between two watermarks. Make that period an explicit value, and claim it in a table with a unique key before doing any work.

```sql
CREATE TABLE job_runs (
  job         text        NOT NULL,
  period      text        NOT NULL,        -- '2026-11-24', '2026-11-24T13', '2026-11'
  state       text        NOT NULL,        -- running | done | failed
  started_at  timestamptz NOT NULL,
  finished_at timestamptz,
  items       integer,
  PRIMARY KEY (job, period)
);
```

```python
def run(job: str, period: str):
    claimed = db.execute(
        "INSERT INTO job_runs (job, period, state, started_at) "
        "VALUES (%s, %s, 'running', now()) ON CONFLICT (job, period) DO NOTHING",
        job, period,
    ).rowcount
    if not claimed:
        state = db.fetch_value("SELECT state FROM job_runs WHERE job=%s AND period=%s", job, period)
        if state == "done":
            return                      # this period is finished; a second run is a no-op
        # 'running' or 'failed': resume (step 4), never start over
    process(period)
    db.execute("UPDATE job_runs SET state='done', finished_at=now() WHERE job=%s AND period=%s",
               job, period)
```

This is what makes duplicate starts harmless: a second replica, the next morning's manual run, and the retry after a crash all find the period already claimed. A lock can still sit in front of it to stop two runs of the same period working at the same time, but the record is what the correctness rests on.

### 3. Derive the period from the schedule, never from `now()`

`day = date.today() - timedelta(days=1)` is correct only when the job starts on time. A run that starts late, a retry after midnight, or a manual re-run the next morning computes a different day. The day it should have processed is never processed, and the day it did process is processed again by the next scheduled run.

- **Pass the period in.** Schedulers that know the scheduled time should hand it to the job (Airflow's logical date, a cloud scheduler's payload, an argument on the manual command). The manual re-run names the period it is re-running.
- **Or continue from the last completed period.** Where the scheduler cannot tell the job its scheduled time, as with a plain Kubernetes `CronJob`, the next period is the one after the newest `done` row in `job_runs`. A job that was down for two days then finds two periods to do, which is what step 5 decides about.
- **Windows are half-open and come from the record, not the clock.** For "since the last run", process `[last_window_end, cutoff)` and store `cutoff` as the new end. `now() - interval '1 hour'` leaves a gap whenever a run starts late and an overlap whenever it starts early.
- **Leave room for late data.** Set `cutoff` a margin behind now (the settlement file lands up to 20 minutes after the hour, the replica lags by a minute), or records written late into a closed window are never picked up. A margin only covers delays shorter than itself. If events can arrive hours or days after they happened, use `event-time-and-late-data`.

The zone a calendar period is cut in (a merchant's business day, a UTC day) is part of the period's definition. Write it down; daylight-saving behaviour is `clock-and-time-correctness`.

### 4. Make a run resumable, in chunks

A run that is killed partway will start again: a deploy drains the node, the pod is OOM-killed, the bank returns a 500 and the Job's `backoffLimit` retries it. If the restart begins from the top, everything before the kill is done twice.

- Split the run into items (a merchant, a file, a page of rows), and record each item done in the same transaction as its local effect.
- Key each item's external effect on `(job, period, item)`, so the bank, provider or email service sees the same key on the retry. A reference built with `uuid4()` per attempt is a new transfer to the bank. The claim behind that key is `idempotency-and-exactly-once`.
- Handle `SIGTERM`: stop taking new items, finish or abandon the current one cleanly, and exit inside the grace period (30 seconds by default on Kubernetes).

```python
for merchant_id in merchants_due(period):
    with db.transaction() as tx:
        if not claim_item(tx, "nightly_payouts", period, merchant_id):
            continue                                   # done on an earlier attempt
        amount = settled_amount(tx, merchant_id, period)
        payout_id = record_payout(tx, merchant_id, period, amount)
    bank.send_transfer(merchant_id, amount, reference=f"payout:{period}:{merchant_id}")
```

### 5. Decide overlap and misfire per job, on purpose

Two decisions every scheduler makes for you by default. Make them yourself, and write them next to the schedule.

**Overlap:** a run is still going when the next one is due.
- **Forbid** (`concurrencyPolicy: Forbid`, APScheduler `max_instances=1`) when runs share data. The next run starts after the current one.
- **Allow** only when each run's period is claimed (step 2) and runs touch disjoint data.
- Measure the run's duration at its worst (month end, Black Friday), not on an average night. The overlap happens on the night the job is slowest, which is when the data is biggest.

**Misfire:** runs that were due while the scheduler, the cluster or the job was down.
- **Every period must be processed** (daily payouts, settlement imports): catch up one period at a time, oldest first, from `job_runs`. Never fire all of them at once at full concurrency, which is a self-inflicted load spike on the downstream that was probably the reason for the outage.
- **Only the latest matters** (refresh a cache, rebuild a report): coalesce into one run (APScheduler `coalesce=True`).
- **Skipping is acceptable**: say so, and alarm on it, because a skip is invisible otherwise.

Know the scheduler's own limits. A `startingDeadlineSeconds` drops a start that is later than the deadline, and with it unset the Kubernetes docs describe the controller refusing to start a job at all after more than 100 missed schedules. APScheduler's `misfire_grace_time` drops a run later than the grace time with only a log warning. All of these skip a period without raising anything.

### 6. Make "did it run" answerable

A job that did not run produces no errors, no logs and no metrics. A job that ran and found nothing to do looks the same from outside.

- Write the `job_runs` row at the start and update it at the end, with the number of items processed. A run that started and never finished is a `running` row with an old `started_at`.
- Alarm on the **absence** of a `done` row for the expected period by a deadline (payouts done by 04:00), not on errors. Also alarm on a `running` row older than the longest normal run.
- Record zero-item runs as runs. "Processed 0 merchants" on a night with 8,000 due is the alarm.

The alarm wiring (dead-man's switches, age-based alerts, per-state gauges) is `observability-for-correctness`. This step is what gives it something to read.

### 7. Give the manual re-run a safe shape

During an incident someone will re-run the job by hand. Decide now what that does.

- The command takes the period as an argument and refuses without one.
- It goes through the same claim as the scheduled run. Re-running a `done` period is a no-op unless an explicit `--force` resets it, and `--force` is logged with who ran it.
- Write the command into the runbook, so nobody reaches for `kubectl create job --from=cronjob/...` with a job that computes its period from `now()`.

## Common Rationalizations

**"We put a lock around it, so it can't run twice."**
The lock stops two runs at the same time. A run that starts after the first one released the lock, a manual re-run, or a retry after a crash all take the lock happily and do the work again.

**"It runs at 02:00, so `date.today() - 1` is yesterday."**
It is yesterday when the job starts on time. The runs that start late are the ones after an incident, which are also the runs someone is watching least carefully.

**"The job is fast, it'll never overlap."**
It is fast on the nights you measured. Month end, a backlog after an outage, or a slow downstream make it slow on exactly the nights when overlap is most expensive.

**"Kubernetes retries the job, so it's resilient."**
It retries from the top. Without per-item records, every retry repeats every effect before the failure.

**"If it doesn't run we'll see errors."**
A job that never starts logs nothing. The first report is usually a customer asking where their money is.

**"We'll just re-run it by hand if it fails."**
A re-run with no period argument processes whatever period `now()` implies, which is rarely the one that failed.

**"We only have one replica."**
Today. The schedule moves with the code into every replica the deployment ever has.

## Red Flags

- `BackgroundScheduler`, `@Scheduled`, `node-cron` or `sidekiq-cron` started inside a web app that runs on more than one replica, or Celery beat running in more than one process
- `date.today()`, `datetime.now()` or `now() - interval` used to decide which period or window a run processes
- A lock acquired and released around the run with no record of which period was completed
- A Kubernetes `CronJob` with no `concurrencyPolicy`, or with `restartPolicy: OnFailure` around a job that is not resumable
- A reference, idempotency key or file name built with `uuid4()` or a timestamp inside the run loop
- A run that records itself only on success, or a `job_runs` table with no period column
- No alarm on a missing run; the only alert is on the job's errors
- `misfire_grace_time`, `startingDeadlineSeconds` or `coalesce` set (or left unset) with no comment saying which periods that skips
- A runbook step that re-runs the job with no period argument

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **Two starts, one period.** Start the job twice for the same period, concurrently. Assert each item's effect happens once.
2. **Sequential re-run.** Run a period to completion, then run it again. Assert zero effects on the second run.
3. **Late start.** Run the job for its scheduled period with the clock set 26 hours later. Assert it processes the scheduled period, not the one `now()` implies.
4. **Window continuity.** Run the windowed job three times with irregular start times. Assert the windows are contiguous and do not overlap, and every record in the range is processed exactly once.
5. **Kill and resume.** Kill the run after half its items. Restart. Assert every item is done once and the external fake saw each reference once.
6. **Missed periods.** With two periods missed, start the job. Assert both are processed, oldest first, one at a time.
7. **Overlap.** Make one run outlast the interval. Assert the next run either waits or touches disjoint periods, as the job's stated policy says.
8. **Missing-run alarm.** Skip a scheduled run in a test environment. Assert the absence alarm fires by its deadline.
