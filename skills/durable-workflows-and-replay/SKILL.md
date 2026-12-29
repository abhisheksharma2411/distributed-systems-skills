---
name: durable-workflows-and-replay
description: Builds and reviews durable workflows on engines that replay code or resume it from recorded steps (Temporal, Restate, DBOS, Azure Durable Functions, AWS Step Functions), so that a deploy does not strand the ones already running and no step has its effect twice. Use when changing, versioning or deploying workflow code while executions are in flight. Use when a workflow shows Running for ever, fails with a non-determinism error, ran an activity more than once, lost a signal, was reset or re-driven, or started again under the same workflow id.
---

# Durable Workflows and Replay

## Overview

A workflow engine records the result of every step. When a worker dies, another one runs the workflow function again from the top, feeds it the recorded results, and carries on where the record ends. This is why a workflow survives crashes, and it has two consequences that surprise people:

- **Your new code has to fit histories that your old code wrote.** A workflow that waits three months for an approval lives through dozens of deploys.
- **The steps are not covered by the guarantee.** The engine records that a step *finished*. If the worker dies, or the timeout ends, after the effect and before the record, the step runs again.

Both go wrong without an error where people look. The workflow is `Running`, the replay test is green, the step says success.

| Defect | What you see |
|---|---|
| A step added, removed, moved or renamed under running workflows | They stay `Running` and make no progress. Nothing has *failed* |
| A changed amount, rate or rule under running workflows | No error at all, also not in a replay test. Old workflows finish with the new value |
| Key for the step's effect built from the run id, or the attempt | A second effect after a reset, a workflow retry or a timeout |
| Key built from the workflow id and the engine's step id | Effects *skipped* once the workflow continues as new, because step ids start again |
| Step timeout shorter than the slowest success | The effect happens once per attempt, and the step is reported as timed out |
| A plain exception in workflow code | On some engines a retry for ever, not a failure |
| Pending messages not handed over when the workflow continues as new | Accepted, and never handled |
| "The workflow id makes it run once" | It starts again after the first one has finished |

## When to Use

- Adding or changing a step, a timer, a branch or a constant in a workflow that has executions in flight
- Writing a step that charges, sends, books or deletes something
- Choosing timeouts, retry limits and idempotency keys for steps
- Building a workflow that runs for weeks, loops, or receives many messages
- Resetting, re-driving or replaying workflows during an incident
- Investigating a workflow that is stuck in `Running`, a step that ran twice, or a message that was accepted and not handled

**NOT for:**
- Deciding which steps a business process needs and how to undo them when a later one fails (sagas, compensation, outbox) — see `distributed-data-consistency`. This skill makes the workflow that runs them safe to deploy and to repeat
- How the receiver of an idempotency key stores and claims it — see `idempotency-and-exactly-once`. This skill says what the key must be made of here
- Rebuilding a read model from an event log — see `event-sourcing-and-projections`. The word replay means something else there
- A cron job or a scheduled run, and which period it covers — see `scheduled-jobs-and-distributed-cron`
- Stopping a worker without cutting off its current work — see `graceful-shutdown-and-draining`
- Changing a value for some users with a flag — see `feature-flags-and-rollout-safety`. A flag read inside workflow code is a change under running workflows, so step 1 applies to it

## Process

### 1. Put every decision into the history

Workflow code must give the same steps in the same order each time it is run on the same history. So everything that can differ between two runs must come from the history: the workflow's input, a step's result, a message, or the engine's own clock and random functions. Time, randomness, environment variables, feature flags, configuration, database reads and iteration over an unordered set do not belong in workflow code. Some SDKs stop you (Temporal's Python sandbox refuses `datetime.now()`), most do not stop all of it.

**Constants are decisions too.** A fee, a limit or an email template that is a constant in the workflow file changes under every running workflow at the next deploy:

```python
FEE_PERCENT = 12    # was 10. A project that was agreed at 10 is now paid out at 88 percent
payout = amount * (100 - FEE_PERCENT) / 100
```

Fix the value when the workflow starts, in its input or in a first step that returns it, and read it from there.

### 2. Sort the change before you deploy it

List the workflow types you touch and how many executions of each are open. If there are any, sort each change:

| Change, seen by a running workflow | What happens on a replaying engine |
|---|---|
| Add, remove, reorder or rename a step, a timer, a child workflow | Breaks. The code no longer fits the history |
| Change a step's arguments, its timeouts, or a timer's length | Accepted **silently**. A finished step keeps its old result, and the rest runs with the new value ([Temporal's list](https://docs.temporal.io/workflow-definition), which names exceptions such as a timer changed to or from zero) |
| Change what a step returns | Accepted or not, depending on whether the new code can read the old recorded result |
| Change the inside of a step | Safe for the replay. Attempts already running still use the old code |

The second row is the one that costs money. On a local Temporal server we changed a fee from 10 to 25 and a timer from one second to one hour under a running workflow. The replay test passed. The old workflow had charged 10 and returned 25.

### 3. Give running workflows a version

For a breaking change there are two ways, and doing nothing is not one of them:

- **Pin.** Running workflows finish on the code they started with, new ones start on the new code. Old workers stay up until their workflows are gone. It is simple to reason about, and right for workflows that last minutes to days.
- **Patch.** One code base with both paths, chosen by a marker in the history. Right for workflows that outlive any version you want to keep running.

```python
if workflow.patched("sanctions-check"):          # False for a history without the marker
    await workflow.execute_activity(check_sanctions, project, ...)
```

Never delete a patch because the feature is old. It can go when no open workflow and no retained history needs the old path, in the steps the engine describes. For each engine:

| Engine | Running workflows after a deploy | Your means |
|---|---|---|
| Temporal | Any worker of the task queue continues them with its own code | [Worker Versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning) to pin, [`patched`](https://docs.temporal.io/develop/python/workflows/versioning) to patch |
| Restate | Stay on the [deployment they started on](https://docs.restate.dev/services/versioning), if every version has its own endpoint | Never change the code behind a registered endpoint; that ends in a journal mismatch |
| DBOS | Recovered only by [the same application version](https://docs.dbos.dev/python/tutorials/upgrading-workflows), by default a hash of the workflow source | Keep old versions running until they are drained, or `DBOS.patch` |
| Azure Durable Functions | Continue on the new code; can [stay in `Running` for good](https://learn.microsoft.com/en-us/azure/azure-functions/durable/durable-functions-versioning) | Orchestration versioning, or side-by-side deployments |
| Step Functions | [Keep the definition](https://docs.aws.amazon.com/step-functions/latest/apireference/API_UpdateStateMachine.html) they started with | The code of a Lambda that a step calls is not part of the definition. Call [a version or an alias](https://docs.aws.amazon.com/step-functions/latest/dg/connect-lambda.html) |

### 4. Replay real histories in CI, and know what that proves

Run the new code against recorded histories before it is merged. The histories must come from **production, and from workflows that are open now**: the oldest ones, one from each waiting state, one from each version still in flight. Histories recorded by the same branch always fit it, and a test on them is always green.

```python
for history in open_histories:        # exported from production, refreshed by a job
    await Replayer(workflows=[ProjectWorkflow]).replay_workflow(history)
```

The replay test finds row one of step 2 and nothing else. For changed values, add a test that finishes an **old** workflow on the **new** code and checks the business result: started at 10 percent, approved after the deploy, paid at 90.

### 5. Give each effect a key that survives the engine

A step that has an effect will run more than once. The other side has to recognise the repeat, by a key. The ids the engine offers are not good keys. Measured on Temporal:

| Key | Retry of the step | Workflow retried or reset | Workflow continued as new |
|---|---|---|---|
| anything with the attempt number | **new key, second effect** | second effect | |
| run id + step id | same | **new run id, second effect** | new |
| workflow id + step id | same | same | **step ids start again at 1: a different effect gets an old key, and is skipped** |
| what the effect is: `payout:project-81`, `bonus:2026Q3:user-7` | same | same | same |

Temporal's documentation [proposes run id plus activity id](https://docs.temporal.io/activity-definition). That covers retries of the activity, and not a reset or a retried workflow. Use the business name of the effect.

Changing a key is itself a change under running workflows. An effect made under the old key is unknown under the new one, so a reset can repeat it. Before you reset anything from before the change, look the effect up at the other side.

### 6. Choose timeouts and retries for the effect, not for the average

- **The timeout must be longer than the slowest success.** When it ends, the engine starts another attempt, and the first one is not stopped. With a timeout of 1 second, work of 2.5 seconds and 3 attempts we got three effects, and the step was reported as failed. Temporal says the same: [longer than the maximum possible time](https://docs.temporal.io/encyclopedia/detecting-activity-failures).
- **For long steps, heartbeat** and use a short heartbeat timeout to notice a dead worker, instead of a short overall timeout. On Temporal a cancellation reaches an activity only through its heartbeat. Without one, the workflow was `CANCELED` and its activity finished the effect anyway.
- **Bound the retries.** The default on Temporal is [unlimited attempts](https://docs.temporal.io/encyclopedia/retry-policies). Mark errors that can't get better (invalid account, declined) as not retryable, and give the rest a limit in time.
- **Don't put a retry policy on the whole workflow** to handle a failing step. It runs all steps again, in a new run.

"Exactly once" in an engine's documentation is about its record. Step Functions Standard runs a task once *unless you specify `Retry`*, and asynchronous Express workflows are [at least once as a whole](https://docs.aws.amazon.com/step-functions/latest/dg/choosing-workflow-type.html).

### 7. Decide what fails a workflow, and alert on one that is stuck

Know the difference between "the workflow failed" and "the workflow can't make progress". In Temporal's Python SDK, `ApplicationError` [fails the workflow, any other exception](https://docs.temporal.io/develop/python/failure-detection) is taken for a bug: the workflow task fails and is retried until somebody deploys a fix. A `ValueError` for bad input is therefore a workflow that is `Running` for ever, and a non-determinism error looks the same from outside.

- Raise the engine's own error for a business outcome, and let it end the workflow or start the compensation.
- **Alert on workflows that make no progress**, not only on failed ones: failing workflow tasks by workflow type, and executions that are older than the longest normal wait in their state.
- After every deploy, look at the workflow task failures before you go on.

### 8. Do not rely on the workflow id for "only once"

A unique workflow id prevents two executions **at the same time**. What happens after the first has finished is a policy, and the default often allows a new one:

- Temporal: the default lets a closed id start again. `REJECT_DUPLICATE` refuses it, but only [while the closed execution is retained](https://docs.temporal.io/workflow-execution/workflowid-runid).
- Step Functions Standard: an execution name can be used again after [90 days](https://docs.aws.amazon.com/step-functions/latest/dg/choosing-workflow-type.html). Express does not check it.
- DBOS: the id [is an idempotency key](https://docs.dbos.dev/python/tutorials/workflow-tutorial), and starting it again returns the existing workflow.

Set the policy on purpose. If a start can arrive later than the retention (a replayed queue, a support tool), check your own table too, and let step 5 protect the effects.

### 9. Keep long workflows short in history, and hand everything over

Histories are limited: Temporal warns at 10,240 events and [ends the execution above 51,200](https://docs.temporal.io/workflow-execution/event), and a Step Functions Standard execution [fails at 25,000](https://docs.aws.amazon.com/step-functions/latest/dg/service-quotas.html). A loop or a workflow with many messages must continue as a new run in time.

The new run knows only what you pass to it. Hand over the messages that were received and not handled yet, the ids already seen (for deduplication), and running totals. We sent 6 signals to a workflow that continued as new after every 2: without the pending list 4 were lost, with it none.

```python
@workflow.init
def __init__(self, client_id: str, pending: list[dict] | None = None) -> None:
    self.pending = list(pending or [])
...
workflow.continue_as_new(args=[client_id, self.pending])
```

[Finish running message handlers](https://docs.temporal.io/handling-messages) before you continue or return.

### 10. Repair with care

Resets, re-drives and forks run steps again from the chosen point.

1. Fix or roll back the code first. A stuck Temporal workflow whose code fits its history again continues by itself, **without a reset**.
2. If you have to reset, choose the latest point that helps, never the first by habit.
3. List the steps after that point that have an effect, and check that their keys are the same in the new run (step 5).
4. Do it for one workflow, look at the other side, then do the rest.

## Common Rationalizations

**"The engine guarantees exactly once."**
It guarantees that it records a result once. The charge happens in your step, and the crash can come between the charge and the record.

**"The replay test is green."**
It says the steps are the same. It does not look at amounts, and on histories from the same branch it does not even say that.

**"Nothing failed after the deploy."**
Workflows that can't replay don't fail. They wait, and the dashboard shows `Running`.

**"It's only a constant."**
It is a constant for new workflows. For those that already run it is a change of contract.

**"The workflow id is unique, so it can't run twice."**
Not at the same time. The queue message that is replayed next week starts it again.

**"We'll just reset them."**
A reset is a decision to run steps again. Which ones, and does the bank know?

**"The timeout is generous, it usually takes two seconds."**
The timeout is for the day it takes forty.

## Red Flags

- A change to the steps of a workflow with no version, patch or pinned worker, and no count of open executions in the pull request
- A rate, limit, price or feature flag read in workflow code and not taken from the input or a step result
- Replay histories in the repository that are recorded by the test suite, or that nobody has refreshed
- An idempotency key with `run_id`, `attempt`, `activity_id` or a fresh UUID in it
- A step timeout that is close to the normal duration, or a payment step with unlimited retries
- `raise ValueError` or any plain exception for a business outcome in workflow code
- Alerts on failed workflows only
- `continue_as_new` with fewer arguments than the workflow has state
- A comment that says the workflow id makes the start idempotent
- A runbook that says "reset to the first task"

## Verification

Each of these fails when the logic it covers is removed. If you can't point at one, that logic is undefended.

1. **Old history, new code.** Replay the histories of open production workflows. Remove the patch and see the test fail.
2. **Old workflow, new value.** Start on the old release, deploy the new one, finish. Assert the agreed amount.
3. **Step repeated.** Let the effect succeed and lose the answer. Assert one effect at the other side.
4. **Slow success.** Make the other side take its slowest known time. Assert one attempt, or one effect.
5. **Reset and workflow retry.** Reset a finished test workflow to its first step. Assert no new effect.
6. **Across a continued run.** Process two pages. Assert the effects of both pages.
7. **Burst.** Send more messages than one run handles, all at once. Assert that every one is handled.
8. **Business error.** Give an input that the workflow must refuse. Assert that it ends as failed, or compensates, and does not stay `Running`.
9. **Late second start.** Start with the same id after the first has finished. Assert the policy you chose.
10. **Stuck alarm.** Deploy a breaking change in a test environment with an open workflow. Assert that the alarm fires.
