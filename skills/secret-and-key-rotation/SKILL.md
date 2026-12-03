---
name: secret-and-key-rotation
description: Rotates signing keys, encryption keys, API credentials and database passwords across a fleet that learns about the change at different times, so no instance rejects what another instance has just started issuing, nothing still in use outlives the key that verifies or decrypts it, and a scheduled rotation cannot cause an outage. Use when rotating or adding a JWT signing key, a JWKS, an HMAC secret, a field-level or envelope encryption key, a database password, an API key or a certificate, or when writing the runbook or automation that does it. Use when authentication fails for some requests after a rotation, users are logged out by one, data cannot be decrypted, or connections start failing hours after a password changed.
---

# Secret and Key Rotation

## Overview

A rotation looks like a config change: put the new value where the old one was. But a credential has at least two sides, the one that issues or encrypts and the one that verifies or decrypts, and in a fleet they learn about the new value at different times: a rolling deploy, a secrets cache with a TTL, a JWKS cached for five minutes, a connection pool that only authenticates when it reconnects. A credential also leaves things behind that depend on it: tokens still inside their lifetime, ciphertext in a table, open connections.

Swapping one value for another in one step breaks both. There is a window where one side has the new value and the other does not, and old artifacts are left that nothing can verify. The failures are partial and delayed, so they rarely look like they were caused by the rotation.

| Defect | How it shows up |
|---|---|
| The issuer switches before every verifier has the new key | 401s for some requests, from some instances, for minutes after each rotation |
| The old key is removed while tokens signed with it are still valid | Every user is logged out at once; clients loop on refresh |
| An encryption key is replaced rather than added | Old rows cannot be decrypted. Or the re-encryption job finishes while some instances still write with the old key, and those rows are lost when it is retired |
| A database password is changed in place | Nothing fails at first, because open connections are already authenticated. Hours later pools reconnect one by one and fail |
| No key identifier on the token or ciphertext | The verifier cannot tell which key to use, so it tries every key, or only ever knows one |
| Secrets read once at startup | A rotation does nothing until every process restarts, and a restart mid-rotation picks up a half-finished state |
| Rotation is manual and rare | Nobody remembers how; the key is years old when it finally has to change in a hurry |

## When to Use

- Rotating, adding or retiring a JWT signing key, a JWKS entry, an HMAC or session secret, or an API key issued to clients
- Rotating a field-level, envelope or data encryption key, or a KMS key that protects one
- Rotating a database, broker or service account password, including through a secrets manager's rotation function
- Writing the runbook, schedule or automation for any of the above, or rotating in an emergency after a leak
- Investigating authentication failures, mass logouts, decryption errors or connection failures that started around a rotation

**NOT for:**
- Verifying an incoming webhook's signature and replay window — see `webhook-delivery-and-consumption`, which also owns accepting two secrets while a webhook secret rotates
- Changing the schema of the table that holds ciphertext, or a general backfill — see `data-migration-and-backfill`. Step 6 here says what a re-encryption backfill must check before a key is retired
- Expiry of tokens and leases compared across hosts' clocks — see `clock-and-time-correctness`
- Old and new code running side by side during a deploy, against one flag — see `feature-flags-and-rollout-safety`
- Alerting on silent wrongness in general — see `observability-for-correctness`. Step 9 lists what to alarm on for keys

## Process

### 1. Write down both sides of every credential

For each secret, before touching it:

| | Example |
|---|---|
| Who issues, signs or encrypts | The auth service signs access and refresh tokens |
| Who verifies or decrypts | The gateway and three services verify tokens |
| How each side learns a new value, and how long that takes | Env var at deploy (one rolling deploy, 15 to 25 minutes); secrets cache (TTL); JWKS cache (`PyJWKClient` keeps the key set for 300 seconds by default) |
| What depends on the old value, and for how long | Access tokens for 1 hour, refresh tokens for 30 days, ciphertext for ever, open connections until the pool recycles them |

The propagation time and the lifetime of dependent artifacts are the two numbers every later step waits on. If you do not know them, measure them first.

### 2. Rotate in phases: add, switch, retire

Never replace a credential in one step. Make every rotation three changes, each one complete across the fleet before the next starts:

```
1. ADD     verifiers accept old and new     wait: every verifier has the new key
2. SWITCH  issuers start using new          wait: everything issued with old has expired or been re-issued
3. RETIRE  verifiers drop old
```

For an encryption key, "verifiers" are the readers that decrypt and "issuers" are the writers that encrypt. For a password, the database is the verifier, and the clients are the issuers.

**Wait for evidence, not a duration.** Phase 2 starts when every instance reports that it has loaded the new key, not when the deploy "should have finished". Phase 3 starts when nothing has verified or decrypted with the old key for longer than the longest artifact lifetime. Export a metric or log field for the key id used on every sign, verify, encrypt and decrypt. Without it, every wait is a guess.

### 3. Put a key id on everything a key produces

- JWTs carry `kid` in the header, and the verifier selects the key by `kid`. Trying every key in turn hides which one was used and gets slower with each rotation.
- Ciphertext carries a key version prefix (`v3:` + token), or uses a format that records the key (an envelope with the wrapped data key and the KMS key id). Fernet tokens carry no key id: `MultiFernet` tries each key in order, which works, but you cannot count rows per key without trying to decrypt them.
- HMAC signatures carry a version (`v1=...`), and an API key carries a prefix or id that says which key record it is.

A verifier that meets an unknown `kid` may refresh its key set once (rate-limited, so forged ids cannot turn it into a fetch on every request), then rejects.

### 4. Publish public keys ahead of use

For asymmetric signing (RS256, ES256, EdDSA), the new public key goes into the JWKS at phase 1, and the auth service only starts signing with it at phase 2, once every verifier's cache has had time to refresh. The old public key stays in the JWKS until the longest-lived token signed with it has expired. That is the refresh token's lifetime, not the access token's. Removing it earlier logs out everyone holding an old refresh token.

For a shared secret (HS256, session secrets), every verifier holds the whole set, so phase 1 is a deploy or a config push to all of them, and phase 2 waits for it to finish everywhere.

### 5. Read secrets through a cache that expires, and recover once on failure

- A secret read once at startup only changes at the next restart. Read it through a client that refreshes on a TTL (AWS's Secrets Manager caching client refreshes hourly by default), or watch the mounted file. The propagation time in step 1 is that TTL plus the slowest refresh.
- When a downstream rejects a credential, fetch the secret again once and retry once. That covers the instance whose cache is just behind.
- A process that restarts during a rotation must load something that works. With AWS Secrets Manager's alternating-users rotation, `AWSCURRENT` always names a working credential and `AWSPREVIOUS` stays valid until the next rotation. With single-user rotation there is a window where the database already has the new password and `AWSCURRENT` still holds the old one, so a process that starts then cannot connect. That is one more reason to avoid it (step 7).

### 6. Encryption keys: add, re-encrypt, check, then retire

Data encrypted with a key needs that key for as long as the data exists.

1. Add the new key to every reader (`MultiFernet([new, old])`, or the new KMS key in the decrypt path). Readers can now decrypt both.
2. Switch every writer to encrypt with the new key, and confirm every instance has switched (step 2's evidence).
3. Re-encrypt existing rows in a resumable backfill (`MultiFernet.rotate()`, or re-wrapping data keys under a new KMS key). Only start the backfill after step 2. An instance still on the old config writes old-key rows behind the backfill.
4. Count the rows still on the old key version. Retire the key only at zero, and count again after retiring, because a slow instance or a restored backup can bring old rows back.
5. Disable the old key before destroying it. KMS key deletion has a 7 to 30 day waiting period for this reason; use it.

KMS automatic rotation is a different operation: it keeps the old key material so existing ciphertext still decrypts, and it re-encrypts nothing. It limits how much data each key version protects, and does nothing about data already written.

### 7. Database and service passwords: two valid credentials at once

Postgres keeps one password per role, and changing it does not disconnect anyone. Open connections stay authenticated, new ones need the new password, and pools find out whenever they next reconnect, spread over hours.

- **Two users, alternating.** Create `app_a` and `app_b` with the same grants. Rotate the one not in use, switch clients to it, and leave the other valid until no connection uses it (`pg_stat_activity` by user). AWS Secrets Manager calls this the alternating-users strategy.
- **Dual passwords**, where the database has them: MySQL 8.0.14+ `ALTER USER ... IDENTIFIED BY 'new' RETAIN CURRENT PASSWORD`, then `DISCARD OLD PASSWORD` once nothing uses the old one.
- **Not single-user, in-place rotation** for anything with more than one client. Between the moment the database's password changes and the moment every client has the new one, new connections fail.
- Give pools a maximum connection lifetime (`pool_recycle`, `maxLifetime`) shorter than the retire wait, so every connection re-authenticates with the new credential while the old one is still valid, instead of failing after it is gone.

### 8. Clients' API keys: let them hold two

Issue a second key without revoking the first, let the client deploy it, show them when the old key was last used, then revoke. A one-key-per-client model turns every rotation into an outage the client has to time to the second.

### 9. Make rotation routine, and alarm on the result

- Rotate on a schedule, automated, frequently enough that it is exercised (a quarter or less). A rotation that runs once a year fails every year.
- Alarm on the age of the oldest active key, on certificates expiring within 30 days, on any sign, verify or decrypt that uses a key past its retire date, and on rows still encrypted with a retired key version (`observability-for-correctness`).
- Write the emergency path separately. After a leak, you skip phase 2's wait and accept what breaks: everyone logged out, in-flight tokens rejected. Decide in advance what that costs, and rehearse it, because during an incident nobody will know.

## Common Rationalizations

**"It's one config value, we just update it."**
It is read by many processes at different times, and other things already depend on the old value. A single swap gives you a window where some instances reject what others issue.

**"The deploy finishes in a few minutes, so we'll rotate right after."**
After the deploy that you watched. A cached JWKS, a secrets cache TTL, a pod that was rescheduled during the deploy, a cron job that only starts at night: wait on a metric that says every instance has the key.

**"Tokens only last an hour."**
Access tokens do. Refresh tokens, remember-me cookies and signed links often last 30 days or more, and removing their key logs everyone out.

**"KMS rotates our key automatically."**
It adds new key material for new encryption and keeps the old material for decryption. Your data stays under whichever version encrypted it.

**"Changing the database password is safe, nothing broke."**
Nothing breaks until the pools reconnect. The failures start hours later, a few instances at a time, and look like a network problem.

**"We'll do it carefully by hand."**
Then the rotation depends on whoever did it last, and that person may have left. Automate it, and run it often enough that it stays working.

## Red Flags

- A runbook step that replaces a secret's value rather than adding a second one
- JWTs with no `kid`, or a verifier configured with exactly one public key
- A single symmetric encryption key read from an env var, with no version on the ciphertext
- A re-encryption job run during the deploy that switches writers to the new key
- Secrets read once at import or startup, with no refresh
- Single-user, in-place password rotation for a database with more than one client
- Connection pools with no maximum connection lifetime
- No metric or log of which key id signed, verified, encrypted or decrypted
- An old key removed on a calendar date rather than after its last use
- No alarm on key age or certificate expiry

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended.

1. **A verifier that has not caught up.** Start a verifier with only the old key set and an issuer that has switched to the new key. Assert the verifier refreshes on the unknown `kid` and accepts the token, and rejects a token with a `kid` that is in no key set.
2. **The add phase changes nothing.** Add a new key to every verifier while issuers still use the old one. Assert zero authentication failures.
3. **Long-lived artifacts survive the switch.** Issue a refresh token with the old key, switch issuers, and refresh with it. Assert it still works until the retire phase.
4. **Old ciphertext still decrypts.** Encrypt with key 1, add key 2 and switch writers. Assert rows written under key 1 still decrypt, and new rows use key 2.
5. **No row is left on the retired key.** Run the re-encryption backfill while one writer instance is still configured with the old key. Assert the check before retiring reports those rows and refuses to retire.
6. **Password rotation does not break connections.** Rotate the database credential while a pool holds open connections and keeps issuing queries through a recycle interval. Assert no query fails.
7. **A process restarted mid-rotation starts.** Restart an instance at each step of the rotation function. Assert it connects every time.
8. **Unused means unused.** Assert that the metric of verifications per key id goes to zero for the old key before the retire step is allowed to run.
