# Clinic booking: availability incidents, November

`booking` (Python, FastAPI) runs with 12 pods behind an HAProxy ingress. It uses
Postgres, `search` (gRPC, in the same cluster) and an SMS provider for reminders.
A pod needs about three minutes from its start until it answers quickly.

1. **A 40-second failover became more than three minutes.** On 4 November the database
   failed over at 09:12 and was back 40 seconds later. All 12 booking pods were
   restarted, and the site was down until 09:15:30.

2. **The SMS provider took the website down.** On 6 November the SMS provider was
   unreachable for 25 minutes. Reminders are sent by a night job. The website answered
   503 to everybody for the whole time.

3. **One bad pod, most of the errors.** On 11 November one node ran out of disk space.
   One of the 12 booking pods was on it. Bookings on that pod failed at once with a 500,
   both probes were green, and 40 to 60 percent of all bookings failed until somebody
   deleted the pod. We expected 8 percent.

4. **Eight idle search pods.** For the flu season we scaled `search` from 4 to 12 pods on
   24 November. The first four stayed at 95 percent CPU and kept timing out. The other
   eight did nothing until booking was deployed the next day.

5. **Restarts when it is busy.** On Monday mornings, when all practices open, booking pods
   are restarted for failed liveness probes, a few at a time, and the rest gets slower.
   CPU is at 30 percent. Slot searches take 1 to 3 seconds at that time.

6. **Read-only for seven hours.** After another failover on 18 November most pods were
   fine within a minute. On three pods every booking failed with "cannot execute INSERT
   in a read-only transaction" until they were restarted in the evening. Their probes
   were green all day.

7. **Every deploy hurts for a minute.** For about a minute after each new pod becomes
   ready, slot pages that go to it take several seconds and some time out.
