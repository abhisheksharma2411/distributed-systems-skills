# Loyalty points: open incidents

Event store: a Postgres `events` table, `(stream_id, version)` plus a
`global_position BIGSERIAL`. Three API pods append. One projector pod runs
`projections.run_forever()`. Deploys restart every pod, usually twice a week.

`EARN_RATE` was 2 points per dollar until 14 March, when marketing changed it
to 1. The config was updated and the app has used 1 since.

1. **Balances higher than statements after deploys.** After the Tuesday deploy,
   about 300 members' app balances were higher than their earn history adds up
   to. The ones we checked were all members with activity in the minute before
   the projector pod restarted.

2. **Negative balances.** A handful of members redeemed the same reward twice,
   seconds apart, from the app and the website, and are now below zero. Both
   redemptions passed the balance check.

3. **The Sunday rebuild.** We ran `rebuild()` to pick up a fix in `handle`. For
   about 25 minutes the app showed zero or partial balances, and roughly 40,000
   members got a "you redeemed a reward" email for redemptions from months ago.

4. **Missing earn events.** Support has a few cases where a `PointsEarned`
   event is in the events table but the member's balance never included it.
   The projector logged no errors. All the cases were during the Black Friday
   peak.

5. **History changed.** After the Sunday rebuild, members who earned before 14
   March now have lower balances than before, and lower than their old
   statement emails said. Some of them are now below zero in the app even
   though they redeemed only what they had.

6. **Redeem is checking a stale balance.** For a few members, `redeem` refuses
   a redemption the app says they can afford, or allows one it says they
   cannot. All are members with more than 100 events.
