# Identity and payouts: rotation incidents, last two quarters

`auth` issues tokens for the web and mobile apps. `gateway` (12 replicas)
verifies them in front of every API. `payouts` stores merchants' bank account
numbers encrypted with `vault/fields.py` and reads them from Postgres through
`vault/db.py`. Keys and passwords live in AWS Secrets Manager and reach the
services as environment variables at deploy, except the database password,
which `db.py` reads at startup. `ROTATION.md` is the runbook.

1. **401s after every signing-key rotation.** For 15 to 25 minutes after the
   quarterly rotation, 30 to 60 percent of API requests fail with
   `401 invalid signature`. It stops on its own.

2. **Everyone logged out in July.** The day after the July rotation every
   mobile user was sent to the login screen, and the apps' refresh retries
   tripled auth traffic for an hour.

3. **Bank details that cannot be decrypted.** After the field-key rotation
   in August, 312 merchants' payouts fail with `cryptography.fernet.InvalidToken`.
   All of those merchants updated their bank details on the afternoon of the
   rotation.

4. **Payout workers failing a day after the password rotation.** The day
   after each monthly database password rotation, payout workers start
   failing with `password authentication failed`, a few pods at a time over
   about eight hours. Restarting a pod fixes it.

5. **A pod that would not start.** During one password rotation a payouts
   pod was rescheduled and crash-looped for about a minute with
   `password authentication failed`, then started normally.

6. **No way to tell which key signed a token.** During incident 1, on-call
   could not tell whether the rejected tokens were signed with the new key or
   were forged, and could not say when the old key stopped being used.

7. **Field key two years old.** The field-encryption key in production was
   created in 2024. The rotation was skipped twice when the engineer who
   ran it was on leave.
