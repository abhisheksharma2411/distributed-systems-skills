# Invoicing platform: data shown to the wrong company

About 3 000 companies share one Postgres 16 database. In August row-level
security was added to `invoices` and `audit_events`, and the API and the jobs
were switched from `billing_owner` to a role of their own, `billing_app`. The
policies were tested by hand in `psql` and are correct.

1. **Dashboard numbers from another company.** Started in the week PgBouncer
   was put in front of the database, and gets worse with traffic. A reload
   usually fixes it. The middleware sets the company on every request, and the
   logs show the right company for the affected requests. PgBouncer is
   configured to clean every session.

2. **Insights adds up everybody.** One customer noticed that the revenue chart
   showed far more than they had ever invoiced. Every company sees the same
   chart. `EXPLAIN` on the chart's query shows no filter by company.

3. **Invoice 1042 belongs to somebody else.** A user opened their own invoice
   1042 and saw another company's customer and amount. Five minutes later it
   was right. No one else could reproduce it.

4. **Signed in as someone else.** On 12 November Redis was slow for 40 minutes.
   A 50 ms timeout had been added to the session lookup the week before. Users
   reported seeing another person's name and company, and it went on for hours
   after Redis was fast again, until the pods were restarted.

5. **Another company's open invoices by email.** The "email me my open
   invoices" button queues a job. On 3 December the mail provider rejected
   messages for ten minutes. 31 companies then received an email that listed
   another company's open invoices. All 31 were second attempts.

6. **One company did everything.** In the audit log, nearly every event from a
   pod belongs to one company, a different one for each pod. The actors are
   real users of other companies.

7. **No monthly statements since August.** The job logs `monthly statements:
   0 companies, done` and exits 0, so no alert fired, and a customer asked
   about it in December. Someone then ran it by hand, from a Python shell in
   which they had just looked at one customer. That time it queued exactly one
   company.
