# Payouts: deploy-time incidents, November

`payouts-api` (Flask under gunicorn, 6 replicas) and `payouts-worker` (SQS
consumer, 4 replicas) run on EKS behind an ALB managed by the AWS Load
Balancer Controller. We deploy about eight times a week. Manifests are in
`deployment.yaml`.

1. **502s at every API deploy.** Each rollout produces 20 to 60 HTTP 502s
   from the ALB, spread over about ten seconds per replica. The ALB logs
   show the target refused the connection or reset it.

2. **Worker pods take exactly 30 seconds to stop.** Every worker pod sits
   in `Terminating` for 30 seconds during a rollout and is then killed.
   Nothing about shutdown appears in its logs.

3. **Settlements delayed 15 minutes after deploys.** After each worker
   rollout, some settlements that were queued before the deploy are paid
   15 minutes late. None of them failed.

4. **Duplicate transfers around deploys.** A few times a month a merchant
   is paid twice for one settlement. Every case was within seconds of a
   worker rollout. The bank does not deduplicate on our reference.

5. **Audit events missing.** The audit team found 214 paid settlements in
   November with no `settlement.paid` event. All were paid in the few
   seconds before a worker pod was killed.

6. **Long payouts cut off.** Large payouts sometimes take 40 seconds at
   the bank. When a deploy lands during one, the merchant gets a 502 even
   though the transfer went through, and some retry it. gunicorn is
   configured to wait 60 seconds for requests to finish.

7. **Metrics drop at every deploy.** The `payouts.created` counter
   undercounts against the database by a few percent, and the gaps line up
   with API deploys.
