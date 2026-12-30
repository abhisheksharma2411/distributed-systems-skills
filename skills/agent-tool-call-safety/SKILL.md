---
name: agent-tool-call-safety
description: Makes the tools an LLM agent calls safe against the agent calling them again, which it does after a timeout, after its context is compacted or a run is resumed, and when parallel calls or several agents converge on one task. Use when exposing a tool that moves money, sends a message, or changes external state to an agent or an MCP server. Use when an agent refunded, emailed or booked something twice. Use when deciding what an agent should be told about a call whose outcome is unknown.
---

# Agent Tool Call Safety

## Overview

An agent is a retry loop with no memory guarantee. A queue redelivers because a message was not acknowledged; an agent re-issues a tool call for reasons that have nothing to do with acknowledgement, and every one of them is normal operation:

| Repeat path | What the agent saw | What actually happened |
|---|---|---|
| **Timeout** | The tool did not answer, so it calls again | The first call may have finished after the deadline |
| **Context loss** | Compaction, summarisation, a resumed or restarted run: the record of the call is gone | The call ran. Nothing in the context says so |
| **Parallel calls** | The model emits two calls in one turn, or two agents share a task | Both reach the tool at once |
| **Framework retry** | The model call after the tool failed, so the framework retries the step | The step's tool call runs again |

None of these is a bug in the model. It cannot know what it no longer sees, and "make sure the customer gets their refund" is a goal it will pursue again after forgetting it already did.

Two things make this harder than the queue case. **The arguments are regenerated on every attempt**: the model rewrites the `reason` field, reorders keys, sends `500` once and `"500"` the next time, so anything that hashes the raw call sees a new request. And **the obvious key is wrong**: the `tool_use` / `call_…` id the model API attaches to a call is minted fresh on every re-issue, so a dedup keyed on it removes only the duplicates that never happen.

This skill covers what is specific to agents: where the repeats come from, what key survives them, and what the model must be told. The dedup mechanism itself, with its atomic claim and unknown-outcome state, belongs to `idempotency-and-exactly-once` and is not restated here.

## When to Use

- Exposing a tool to an agent, or an MCP server, that moves money, sends a message, books, cancels, deletes, or calls a third party
- Reviewing an agent loop that has retries, parallel tool calls, context compaction, or resumable runs
- Writing the result a tool returns on timeout or provider error, which is what decides the model's next move
- Investigating a support or ops agent that refunded, emailed, or provisioned something twice
- Answering "what did this agent actually do?" after an incident

**NOT for:**
- How the claim, the dedup store and the unknown state work — see `idempotency-and-exactly-once`. This skill decides the key and the replay contract; that one makes them hold
- Retry counts, timeouts and backoff for the tool's own downstream call — see `resilience-patterns`
- An agent consuming a queue: the redelivery there is the broker's — see `queue-semantics-and-replay`
- Ledger design for the money a tool moves — see `money-movement-correctness`

## Process

### 1. Classify every tool by what a second call does

Before keys or wrappers, write down for each tool what happens if it runs twice with the same intent.

| Class | Second call | Examples | Needs |
|---|---|---|---|
| **Read-only** | Nothing | `get_order`, `search_docs` | Nothing |
| **Naturally idempotent** | Same end state | `set_shipping_address(order, addr)` | A check that it really is: "set" tools that append history are not |
| **Effectful** | A second effect | `issue_refund`, `send_email`, `create_ticket` | A key, a ledger, a replay contract |
| **Irreversible** | A second effect nobody can take back | Payouts, emails to customers, deletes, trades | All of the above, plus step 6 |

MCP has `readOnlyHint`, `destructiveHint` and `idempotentHint` for this. Set them, and remember what they are: **hints to the client, not enforcement**. The spec tells clients to treat annotations from an untrusted server as untrusted. `idempotentHint: true` on a tool that has not been tested twice is a claim a client may act on — by retrying freely.

### 2. Key on the run and the intent, never on the call

The key has to be identical on every repeat path in the table above and different for two genuinely separate requests.

```python
# Wrong: a new id every time the model re-issues the call.
key = tool_call.id                      # "toolu_01A…" / "call_9x…"

# Wrong: a new id every time the process restarts, which is when resume happens.
key = f"{uuid4()}:{tool_call.name}"

# Wrong: the model rewrites `reason` on every attempt.
key = sha256(json.dumps(tool_call.input))

# Right: the unit of work that survives a restart, plus what the call does.
key = f"refund:{ticket.id}:{args['order_id']}:{args['amount_cents']}"
```

The scope (here the ticket) must come from outside the model: a task id, a ticket number, a conversation id that is stored and reloaded on resume. **Never let the model supply its own idempotency key**: it will invent a fresh one exactly when you need it to repeat the old one.

The intent part comes from the arguments that define the effect. Leave out free text the model paraphrases (`reason`, `note`, `message_to_customer`) and anything injected by the framework. Normalise the rest: bind positional and keyword arguments to the signature, fill in defaults, and coerce types the schema declares, so `500`, `"500"` and `500.0` cannot be three different refunds.

Scoping matters in the other direction too. A key without the run in it merges two customers' identical requests ("refund the delivery fee on order 1182" from two different agents on two different tickets) into one, and the second customer's refund never happens.

For a Python implementation of this shape, see [justonce's `agent_tools`](https://github.com/abhisheksharma2411/justonce#agent-tool-calls-the-repeats-an-agent-makes): it binds arguments to the signature, refuses calls made outside a run, and keeps a ledger per run.

### 3. Pass the key through to the provider

A dedup in front of the tool protects against the agent. It does not protect against your own HTTP client retrying the provider call underneath it, or against the first attempt landing after the timeout. Send the same derived key as the provider's idempotency key (`Idempotency-Key` on Stripe and most payment APIs), so both sides agree on what one refund is.

### 4. Make the replay answer something the model can act on

When the key has already run, return the recorded result and say it is a replay:

```json
{"status": "already_done", "refund_id": "re_3Pq…", "done_at": "2026-11-30T10:42:00Z",
 "note": "This refund was issued earlier in this ticket. Do not issue it again."}
```

Not an error: an error tells the model to try something else, and the something else is usually the same tool with slightly different arguments. Not silently identical either, when the model has lost context: it will report success and then go looking for the refund it thinks it is still owed.

If the same key arrives with *different* effect-defining arguments, refuse and say so. That is either a model that changed its mind about the amount, or two intents that collided on a key that was too coarse. Both need a human or a re-plan, not a guess.

### 5. Never tell the model a timeout failed

A timeout is the unknown outcome. The tool result on timeout decides whether the agent retries, so it must be true:

```python
# Wrong: invites a retry of something that may have happened.
return {"error": "Refund failed, please try again."}

# Right: says what is known, and gives the model a safe next step.
return {"status": "unknown",
        "message": "The refund may or may not have been issued. Do not call issue_refund again. "
                   "Call get_refund_status with this order_id to find out."}
```

Pair every effectful tool with a read-only status tool that queries the provider, not your own records. That gives the model a way to reconcile that is not "do it again". With the key from step 3, a retry that does slip through is deduplicated by the provider. Without it, this message is the only guard.

### 6. Split irreversible tools into prepare and commit

For anything that cannot be undone, the tool the model calls first should not do it:

- `prepare_refund(order_id, amount_cents)` returns a draft id and what would happen. Repeating it is harmless.
- `commit_refund(draft_id)` performs it, keyed on the draft id, which makes a repeat a natural no-op.

The draft is where a confirmation, a human approval, or a per-run limit sits (no more than N refunds or M dollars per ticket). A confirmation prompt on a single-step tool does not stop the repeat: after a resume, the agent asks again and the human, seeing a reasonable request, approves it again.

### 7. Let parallel calls lose cleanly

Two identical calls in one turn, or two agents on one task, reach the claim at the same moment. The loser must get an answer, not a second execution: "in progress, check back with get_refund_status", or a short wait for the winner's result. The claim being atomic is `idempotency-and-exactly-once`'s job. Choosing the loser's message is yours, because it is the next thing the model reads.

### 8. Keep a ledger, not a transcript

The transcript is the worst source for "what did this agent do?". It is compacted, truncated and summarised by design. It records what the model believed, and a timed-out call that succeeded appears there as a failure. Record every effectful call outside the conversation: run id, tool, key, arguments, state (in progress, succeeded, failed, unknown) and result. Then make the incident question one query:

```sql
SELECT tool, key, state, created_at FROM tool_effects
WHERE run_id = 'ticket-48213' ORDER BY created_at;
```

A row stuck in `unknown` is a call that started and never reported back. That is the list to reconcile against the provider, and nothing in the transcript can produce it.

The ledger alone cannot show a double refund whose key changed: it holds two rows that both look right. Compare it with an export from the provider, grouped by run and intent instead of by key. [`effect-ledger-audit.js`](../../references/effect-ledger-audit.js) does this on two JSON Lines files and exits 1 when it finds something:

```bash
node effect-ledger-audit.js ledger.jsonl provider.jsonl \
  --intent issue_refund=order_id,amount_cents
```

## Common Rationalizations

**"The model won't call the same tool twice. It can see it already did."**
Only while the call is in its context. Compaction, a resumed run, a sub-agent and a second agent all lack it. The timeout case is worse: the context shows a failure, so calling again is the correct move from what the model can see.

**"We pass the tool call id as the idempotency key."**
That id identifies one message from the model. A re-issued call is a new message with a new id, so this key only deduplicates a framework delivering the same message twice, which is the rarest of the four repeat paths.

**"The payment provider has idempotency keys."**
It does, and it deduplicates exactly what you send it. If the key changes on every attempt, every attempt is a new refund to the provider too. Step 3 works only after step 2.

**"We show the user a confirmation before every refund."**
The confirmation runs again on the repeat. Humans approve reasonable-looking requests, and a second "refund £40 for the late delivery" looks reasonable. A confirmation gates intent. It does not dedupe.

**"Retries are turned off in our agent framework."**
That setting covers one of four repeat paths. Context compaction, resume after a crash, parallel tool calls and a second agent are not retries in the framework's sense, and none of them is affected by it.

**"It's an internal ops agent, not customer-facing."**
The duplicates it makes are external: a vendor paid twice, a ticket closed twice, a page sent to on-call twice. Internal callers do not make effects reversible.

## Red Flags

- `tool_call.id`, `tool_use_id`, or a `uuid4()` anywhere in an idempotency key
- A key or fingerprint computed over the full tool input, free-text fields included
- A tool schema with an `idempotency_key` parameter the model is expected to fill in
- A tool that returns "failed, please retry" (or raises) on a timeout from a provider that may have applied the call
- `idempotentHint: true` (or `destructiveHint: false`) on a tool that moves money or sends messages
- An effectful tool with no matching read-only status tool
- An irreversible action performed in one step on the model's first call
- "What did the agent do?" answered by reading the conversation log
- A keyed tool whose key has no run, ticket or task component
- Parallel tool calls enabled with no test of two identical calls arriving together

## Verification

Each of these fails concretely when the corresponding logic is removed. If you cannot point at one, that logic is undefended.

1. **The re-issued call.** Call the tool twice in one run with a different call id and reordered arguments, and a reworded `reason`. Assert exactly one provider call and that the second result is marked as a replay. Keying on the call id or hashing the raw input fails this.
2. **The resume.** Run the call, discard every in-memory object (new process, new agent instance, empty context), reload the run id, call again. Assert one provider call. A key with a per-process component fails this.
3. **Two runs, one request.** Make the identical call from two different run ids. Assert two provider calls. A key without the run fails this, and silently drops a real customer's request.
4. **The timeout.** Stub the provider to apply the effect and then time out. Assert the tool result says the outcome is unknown and does not invite a retry, and that a following call does not produce a second provider call.
5. **The race.** Fire the same call from two threads at once. Assert one provider call and that the loser receives an answer it can act on, not an exception the model will retry around.
6. **The provider sees the same key.** Assert the idempotency key sent to the provider is identical across the attempts in (1) and (2).
7. **The ledger answers without the transcript.** After (4), assert the run's ledger shows the call in `unknown`, with the transcript discarded.
