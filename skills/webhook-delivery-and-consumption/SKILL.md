---
name: webhook-delivery-and-consumption
description: Builds and reviews webhook receivers and senders so a forged, replayed, late, reordered or missed notification cannot change state wrongly, and one slow subscriber cannot hold up the rest. Use when writing an endpoint that receives a payment provider's, GitHub's or a partner's webhooks, or when building a service that sends webhooks to customers. Use when signature checks fail intermittently, an endpoint was disabled by its provider, or a later event was overwritten by an earlier one.
---

# Webhook Delivery and Consumption

## Overview

A webhook is a queue message that arrives over the public internet, from a system you do not run, through an HTTP request you have a few seconds to answer. Everything `queue-semantics-and-replay` says about at-least-once delivery holds, and four things are worse:

- **Anyone can send it.** The endpoint is a public URL. The signature is the only thing separating the provider from an attacker who has read the provider's docs.
- **The sender decides the retry policy, and the timeout.** A slow handler is a failed delivery. Enough failed deliveries and some providers disable the endpoint, which is an outage nobody alerts on because nothing errors after that.
- **Order is not promised.** Providers say so in their docs. `payment.refunded` can arrive before `payment.succeeded`, and a handler that writes the payload's status straight to the row moves a refunded order back to paid.
- **Missed is permanent unless you go and get it.** Each provider retries for a window and then stops. GitHub does not retry a failed delivery at all. Events sent while you were down are only recovered if something asks the provider's API for them.

Each of these passes every test that posts a well-formed payload to the handler once.

| Defect | How it shows up |
|---|---|
| Signature checked over re-serialized JSON | Verification fails for some payloads only (non-ASCII names, floats, key order) and someone adds a fallback that accepts them |
| No timestamp check | A captured request can be replayed next month and is accepted |
| Work done inside the request | Timeouts at peak, provider retries, endpoint disabled |
| Deduplicating on object id and type | A second partial refund on the same charge is dropped as a duplicate |
| Writing payload state without an order check | Refunded orders flip back to paid |
| No backfill after downtime | Three days of events never processed, found at month-end close |
| One delivery queue for every subscriber | One customer's slow endpoint delays everyone's webhooks by hours |
| New event id per delivery attempt | Subscribers cannot deduplicate, and double-ship |

## When to Use

- Writing or reviewing an endpoint that receives webhooks from Stripe, Adyen, PayPal, GitHub, Shopify, Twilio or any partner
- Building a service that sends webhooks to customers or other teams
- Rotating a webhook signing secret
- Recovering from an outage of a webhook endpoint, or from the provider disabling it
- Investigating signature failures that come and go, events processed twice, or state that went backwards

**NOT for:**
- The claim that makes the effect run once (the dedup table, the unknown outcome, the key) — see `idempotency-and-exactly-once`. This skill chooses the provider's event id as the key and puts the claim in the right place; that one makes the claim hold
- Consuming from a broker you run: ack placement, poison messages, DLQ replay — see `queue-semantics-and-replay`. Once a webhook is in your own queue, that skill owns it
- Rotating any other key or password, and the phases behind accepting two secrets at once — see `secret-and-key-rotation`
- A webhook that arrives before the row it refers to has replicated to your region — see `multi-region-and-replication-lag`
- Timeouts, retries and circuit breakers on your outbound call to the provider's API — see `resilience-patterns`
- Matching provider settlement reports against your ledger — see `money-movement-correctness`

## Process

### 1. Verify the signature over the exact bytes received

The provider signed the bytes it sent. Parse them and serialize again, and the bytes are different: key order, whitespace, `é` versus `é`, `1.0` versus `1`. Verification then fails for some payloads and not others, which is worse than failing for all of them, because it looks like the provider's bug.

```python
# Wrong: the signature was computed over the raw body, not over this.
payload = json.dumps(request.get_json())
expected = hmac.new(secret, payload.encode(), sha256).hexdigest()

# Right: the raw bytes, a constant-time compare, and a timestamp window.
raw = request.get_data()                      # before anything parses it
ts, sigs = parse_header(request.headers["Webhook-Signature"])
if abs(time.time() - ts) > 300:
    abort(400)                                # a replay of a captured request
signed = f"{ts}.".encode() + raw
expected = hmac.new(secret, signed, sha256).hexdigest()
if not any(hmac.compare_digest(expected, s) for s in sigs):
    abort(400)
```

- **A failed check is a rejection, never a warning.** "Log and continue" turns the signature into decoration, and it is usually added during an incident to stop the provider retrying.
- **Check the timestamp** when the provider signs one (Stripe's `t=`, the Standard Webhooks `webhook-timestamp`). The signature proves who sent it, not when. Without the window, a captured request is valid forever. Where the provider signs no timestamp, as with GitHub's `X-Hub-Signature-256`, the dedup in step 3 is what stops a replay.
- **Accept more than one secret during rotation.** Verify against the new and the old secret until the old one is retired, or the rotation drops every event in between.
- **Frameworks parse early.** Body-parsing middleware often consumes the raw body before the handler runs. Get the raw bytes on the webhook route specifically, and test it with a payload containing a non-ASCII character.

### 2. Store first, answer, then process

The provider waits a few seconds, then counts the delivery as failed and sends it again. A handler that calls your ledger, the provider's API and an email service inside the request is fast in testing and slow at peak, exactly when deliveries arrive fastest.

```python
@app.post("/webhooks/payco")
def receive():
    raw = request.get_data()
    event = verify(raw, request.headers)          # step 1, or 400
    with db.transaction() as tx:
        tx.execute(
            "INSERT INTO webhook_inbox (event_id, type, body, received_at) "
            "VALUES (%s, %s, %s, now()) ON CONFLICT (event_id) DO NOTHING",
            event["id"], event["type"], raw,
        )
    return "", 200                                # durable, so it is safe to answer
```

A worker reads the inbox and does the work. The answer goes out only after the event is stored durably; answering before the insert commits loses the event on a crash, and the provider will not send it again. Return 2xx for an event type you do not handle, or it is retried for days and counts against the endpoint's health.

Watch for the second consumer of response time: an endpoint the provider sees failing for long enough may be disabled. Alert on your own webhook endpoint's non-2xx rate and latency, and on the provider's disabled-endpoint notification, which usually goes to an email address nobody reads.

### 3. Deduplicate on the event id, in the same transaction as the work

Providers send the same event more than once: retries after a timeout you did answer, and redeliveries on their side. The key is the provider's **event id**, the one that stays the same across deliveries (`evt_...`, `X-GitHub-Delivery`, `webhook-id`).

Not the object id. `charge.refunded` for `ch_1` arrives twice for two different partial refunds. Keyed on `(type, object_id)` the second is dropped as a duplicate, and the customer's second refund never reaches your books.

The processed mark and the effect commit together, or the mark is set only after the effect. Marking an event processed in one commit and doing the work in another means a crash between them leaves an event marked done that was never applied. How to make the effect itself safe to repeat is `idempotency-and-exactly-once`.

### 4. Never let an older event overwrite newer state

Webhooks are not ordered. A retry of an earlier event arrives after a later one, and two events created in the same second can arrive in either order. A handler that writes the payload's status straight onto the row will sooner or later write an old status over a new one.

Pick one, per object type:

- **Fetch the current state.** Treat the webhook as "this object changed" and read the object from the provider's API. This is the safest choice for anything involving money, and also means a forged payload whose signature somehow passed carries no data you trust.
- **Compare a version.** Apply only when the event is newer than what is stored, by a version or sequence the provider gives you, or by the object's own `updated`/`created` timestamp from the provider (never your receive time).
- **Allow only forward transitions.** `refunded` cannot go back to `succeeded`. Encode the state machine and refuse the backward move.

```sql
UPDATE orders SET status = :status, provider_updated = :updated
WHERE provider_id = :id AND provider_updated < :updated;
```

### 5. Treat the payload as a notification, not the record

A "fat" event carries the object as it was when the event was created, not as it is when you process it. By the time a delayed retry arrives, that snapshot may be days old. For money movement, fetch the object before acting on it (step 4), and accept the extra API call. Use the payload for routing and for cases where staleness cannot change the decision.

Some providers now send "thin" events that carry only the id, which makes this explicit. Handle both shapes the same way: id in, current state from the API.

### 6. Plan for the events you never received

Your endpoint was down, the provider disabled it, a deploy broke signature verification for an afternoon, or the provider gave up retrying. Each leaves a gap that nothing fills by itself.

- **Know how to list what was sent.** Most payment providers expose an events list or a delivery log you can page through by time (Stripe's covers 30 days). Write the backfill job before you need it: page through events since the last one you processed, and feed each through the same inbox insert as step 2, so step 3's dedup absorbs everything you already had.
- **Alarm on silence.** If you normally receive 200 events an hour and receive none, that is an outage of the provider path, and no error is raised anywhere. Alert on time since the last received event, measured against the usual rate (`observability-for-correctness`).
- **Reconcile on a schedule** for money. Webhooks tell you things sooner; a periodic comparison against the provider's API is what tells you nothing was missed.

### 7. When you are the sender

Your subscribers face all of the above, and how you send decides whether they can handle it.

- **One stable event id per event.** Generate it when the event is created and send the same id on every attempt. An id minted per attempt makes every retry look like a new event to a subscriber doing step 3 correctly.
- **Sign a timestamp with the body**, and document the scheme. Follow the Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`) unless you have a reason not to; subscribers then get existing verification libraries.
- **Isolate subscribers.** One queue drained by one worker means one subscriber whose endpoint takes 30 seconds to time out delays every other subscriber. Give each endpoint its own queue or its own concurrency limit, use a short timeout (a few seconds), and never retry inline with `sleep`.
- **Retry with backoff and jitter over a stated window**, then move the event to a per-subscriber dead-letter store and tell the subscriber. Dropping after N attempts with a log line loses the event for both of you.
- **Let subscribers pull.** An events list endpoint, paged by time and filterable by type, is how a subscriber recovers from their own outage without asking you to replay by hand.
- **Disabling an endpoint is a notification, not a silent state change.** Tell the owner, and make re-enabling offer to redeliver what was held.

## Common Rationalizations

**"We verify the signature, so the payload is trustworthy."**
It is trustworthy as to who sent it. It says nothing about whether it is the latest event, whether you already processed it, or whether it is the same request replayed months later.

**"Our handler is fast enough to do the work inline."**
In testing. At peak, the downstream calls slow down at the same moment the provider sends the most events, and every slow answer becomes a retry that adds to the load.

**"Signature failures are the provider's bug; we'll accept them for now."**
Intermittent failures are almost always re-serialization on your side. Accepting unsigned requests turns a public URL into an unauthenticated write to your payments state.

**"Events arrive in order in practice."**
They do in testing, where one request is in flight at a time. Under retries, they do not, and providers' docs say not to rely on it.

**"The provider retries, so we can't miss anything."**
For a window, and then it stops. Some providers disable the endpoint first. A gap longer than the retry window is only recovered by a backfill.

**"We dedupe on the charge id."**
Then you have decided one charge produces at most one event of each type. Partial refunds, multiple disputes, and repeated updates all break that.

**"Subscribers can handle duplicates."**
Only if you send a stable event id. A fresh id per attempt makes your retries indistinguishable from new events.

## Red Flags

- `json.dumps(request.json)` or any re-serialized body anywhere in signature verification
- A signature mismatch branch that logs and continues, or a feature flag that skips verification
- `==` instead of a constant-time compare on the signature
- No timestamp tolerance check when the provider signs a timestamp
- Calls to the ledger, the provider's API or an email service inside the webhook request handler
- A `200` returned before the event is stored, or a `4xx`/`5xx` returned for event types you ignore
- A processed-events table keyed on object id, or on object id and type
- `UPDATE ... SET status = :payload_status` with no version, timestamp or transition check
- No job anywhere that lists the provider's events since a given time
- An outbound sender with one queue for every subscriber, or `time.sleep` between retries in the sending loop
- `uuid4()` generated inside the send attempt rather than when the event is created
- An outbound retry loop that ends in a log line instead of a dead-letter store

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **Raw-body signature.** Post a correctly signed payload containing a non-ASCII character and a float. Assert it is accepted. Post the same body with one byte changed. Assert `400` and no row in the inbox.
2. **Replay window.** Post a correctly signed payload with a timestamp ten minutes old. Assert it is rejected.
3. **Ack is durable.** Kill the process after the inbox insert commits and before processing. Restart. Assert the event is processed.
4. **Same event twice.** Deliver one event id twice, concurrently. Assert one effect.
5. **Two events for one object.** Deliver two different `charge.refunded` events for the same charge. Assert both refunds are recorded.
6. **Out of order.** Deliver `refunded`, then `succeeded` for the same payment. Assert the order ends `refunded`.
7. **Backfill.** With the endpoint down, create events at the fake provider. Run the backfill. Assert every event is processed once, including those already in the inbox.
8. **Slow subscriber (sender).** Point one subscriber at an endpoint that hangs. Assert other subscribers' deliveries complete within their normal latency.
9. **Stable event id (sender).** Fail the first delivery attempt. Assert the retry carries the same event id and signature scheme.
