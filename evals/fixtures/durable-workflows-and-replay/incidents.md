# Freelance marketplace: workflow incidents, November and December

Everything runs on Temporal with the Python SDK. `workflows/` and `activities/` are
what is deployed now (release 2026.11.3). The workers are a normal rolling
deployment, and we do not use worker versioning. `api/projects.py` starts and approves
projects, and also handles the `project.created` queue. `ci/test_replay.py` was green
for every release.

The bank gives back the first transfer when it sees an idempotency key again.

1. **Freelancers paid 2% less than agreed.** Release 2026.11.2 changed the fee for new
   projects from 10 to 12 percent. Projects that were already running at the time, with
   a contract that says 10, were paid out at 88 percent as well. No errors anywhere.

2. **Approved, and never paid.** Since release 2026.11.3 (the sanctions check) 1,214
   projects that clients have approved were not paid out. Temporal shows them all as
   Running. No alert fired: we alert on failed workflows, and none has failed. We found
   out from freelancers, nine days later.

3. **Clients charged twice.** To get 40 of the projects from incident 2 moving, support
   rolled the workers back for an hour and used `temporal workflow reset --type
   FirstWorkflowTask` on them. All 40 clients were charged the deposit a second time.

4. **Two or three transfers for one project at month end.** On 30 November the bank was
   slow. 61 freelancers received the same payout two or three times. In the UI the
   activity shows timeouts, then success.

5. **Only the first hundred bonuses arrived.** The Q3 bonus run went through 2,300
   freelancers, and every activity is green. The bank has 100 transfers.

6. **Timesheets that were accepted and never invoiced.** For our largest clients, a few
   timesheets a week get a 200 from the API and never turn into an invoice. It happens
   after a burst, when a client submits many at once. Small clients are not affected.

7. **One project that hangs for ever.** A freelancer in Portugal, contract approved, IBAN
   correct. The workflow has been Running for five weeks and there is no failed activity
   in it. Nobody was told that Portugal is not supported.

8. **Finished projects that started again.** On 9 December we replayed two days of the
   `project.created` queue after a consumer bug. 17 projects that were already finished
   and paid started again, and their clients were charged.
