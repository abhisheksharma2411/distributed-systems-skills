# Building energy platform: numbers that do not add up

About 9 000 meters in 1 200 buildings send one reading a minute. Usage is billed
by the hour from `hourly_usage`. A Flink job feeds the live chart and the
overload alarm.

1. **Hourly usage is lower than the meters say.** Most buildings are 1 to 6%
   under the counters on their own meters. Basements with poor reception are
   worst. The readings are all in the `readings` table. The job has never
   failed, and running it again changes nothing.

2. **Hourly usage stopped for everybody.** Nothing has been written since 14:00
   on 9 November. The job is green and logs `1 rows` every hour. Meter 4417 was
   replaced that day.

3. **Daily totals in India are always a little off.** Building managers in
   Mumbai compare `daily_usage` with their own meters. Every day differs, some
   up, some down. New York has never complained. The monthly sums are almost
   right.

4. **The alarm is silent at night.** One partition carries a single factory,
   which is switched off from 22:00 to 06:00. During those hours no building
   served by the same subtask gets a point on its live chart, or an alarm. At
   06:00 all of the missing points arrive at once.

5. **The live chart went from too low to absurd.** Single minutes used to be
   short by a few percent. In October `allowedLateness` was added to
   `LoadPerMinute`. Since then the chart shows up to ten times the real load
   for some minutes, and other minutes are still short. The job reports no
   errors.

6. **Half of the readings vanished in a replay.** After a bug fix the job was
   restarted from the beginning of the topic, two weeks back. The replay took 20
   minutes. Many old minutes came out with far less load than the first time.

7. **An invoice changed after it was sent.** On 20 November someone fixed
   October by emptying `hourly_usage` and running the job again. A customer then
   downloaded their October invoice from the portal: 431.20, where the one that
   was sent and paid says 412.30. 380 October invoices now differ.
