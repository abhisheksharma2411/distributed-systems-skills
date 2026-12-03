"""Monthly merchant statement: every ledger entry in the month, and the total."""

from orders.db import replica

PAGE = 500


def build_statement(merchant_id, month_start, month_end):
    entries, offset = [], 0
    while True:
        page = replica.execute(
            "SELECT id, kind, amount, created_at FROM ledger_entries "
            "WHERE merchant_id = %s AND created_at >= %s AND created_at < %s "
            "ORDER BY created_at DESC LIMIT %s OFFSET %s",
            (merchant_id, month_start, month_end, PAGE, offset),
        ).fetchall()
        if not page:
            break
        entries.extend(page)
        offset += PAGE
    return {"entries": entries, "total": sum(e["amount"] for e in entries)}
