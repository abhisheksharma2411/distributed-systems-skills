# Support agent: platform notes

**What it does.** One agent run per support ticket. It reads the order, decides
whether a refund is due, issues it through PayCo, and emails the customer. Tools
are served over MCP from `support_tools.py`; the runner is `runner.py`.

**Deploys.** Workers are redeployed several times a day. A ticket in progress
when its worker stops is picked up by another worker, which reloads the
transcript and continues.

**PayCo.** Refund calls take 1-12 seconds. PayCo accepts an idempotency key and
returns the original refund for a repeated key within 24 hours. The client
retries twice on connection errors.

**Audit.** Finance and support leads review agent actions by reading the stored
transcript for the ticket.

**Open incidents:**

- Finance found 31 orders refunded twice last month. Every one was on a ticket
  that ran long, and in most of them the transcript shows only one refund.
- During PayCo's slow afternoon on the 14th, several customers got two refunds
  and two emails a few seconds apart. The transcripts show a "Refund failed"
  tool result followed by a second `issue_refund` call that succeeded.
- A customer received two identical "your refund is on its way" emails. The
  transcript for that ticket shows two `email_customer` calls in the same turn.
- Nobody can say how many refunds the agent issued on the 14th. The PayCo
  dashboard and the transcripts give different numbers.
