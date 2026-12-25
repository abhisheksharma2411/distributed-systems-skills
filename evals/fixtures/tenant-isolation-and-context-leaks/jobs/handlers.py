"""What the jobs do."""

from app import db
from app.clients import mailer


def email_open_invoices(to):
    """Send a company the list of its open invoices."""
    with db.connection() as conn:
        rows = conn.execute(
            "SELECT number, customer, total FROM invoices WHERE status = 'open' ORDER BY number"
        ).fetchall()
    mailer.send(to, "Your open invoices", "\n".join(f"#{n} {c}: {t}" for n, c, t in rows))


HANDLERS = {"email_open_invoices": email_open_invoices}
