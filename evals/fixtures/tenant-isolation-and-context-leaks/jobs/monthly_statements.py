"""Monthly statements for every company with open invoices. Run by cron on the 1st."""

import logging

from app import db

log = logging.getLogger(__name__)


def run(queue):
    with db.connection() as conn:
        companies = conn.execute(
            "SELECT c.id, c.billing_email FROM companies c"
            " WHERE EXISTS (SELECT 1 FROM invoices i WHERE i.company_id = c.id AND i.status = 'open')"
        ).fetchall()
    for company_id, email in companies:
        queue.put({"name": "email_open_invoices", "args": {"to": email}, "company_id": company_id})
    log.info("monthly statements: %d companies, done", len(companies))
