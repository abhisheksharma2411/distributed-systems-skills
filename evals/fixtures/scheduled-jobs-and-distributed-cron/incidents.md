# Payments: scheduled job incidents, November

Jobs: `nightly-payouts` and `settlement-sync` are Kubernetes CronJobs
(`cronjobs.yaml`). Statement emails are scheduled inside the API service
(`statements.py`). There are about 8,000 merchants with payouts enabled.

1. **Merchants paid twice on 11 November.** The bank's API returned 503s for
   a few minutes during the run. About 2,700 merchants, all early in merchant
   id order, received two transfers with different references. The run
   eventually succeeded.

2. **Monday never paid, Tuesday paid twice.** A cluster upgrade ran from
   01:40 to 02:30 UTC on Tuesday 18 November and the 02:00 run never
   started. Nobody noticed until merchants emailed on Wednesday morning. At
   09:15 on Wednesday the on-call ran the job by hand as the runbook says.
   Merchants now have no payout for Monday's settlements and two for
   Tuesday's.

3. **Nobody was paged for the missed run.** Our only alert is on job
   failures. `job_history` has no row for 18 November and nothing looked at
   it.

4. **Settlements missing or duplicated on busy days.** On days when the
   cluster is short of nodes, some processor settlements are missing from
   our table and a few appear twice. Pods for `settlement-sync` sometimes
   wait several minutes for a node before they start.

5. **Month-end double import.** On 30 November one `settlement-sync` run
   took 74 minutes. The next hour's run started while it was still going,
   and several hundred settlements were inserted twice. Payouts on 1
   December over-paid those merchants.

6. **Three statement emails.** Since the API was scaled from one replica to
   three in October, merchants get between three and twelve copies of the
   daily statement email.
