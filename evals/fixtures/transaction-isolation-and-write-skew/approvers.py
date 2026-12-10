"""Payout approvers. A merchant must always keep at least one."""

from .db import transaction


class LastApprover(Exception):
    pass


def remove_approver(merchant_id, user_id):
    with transaction("REPEATABLE READ") as conn:
        remaining = conn.execute(
            "SELECT count(*) FROM approvers WHERE merchant_id = %s", (merchant_id,)
        ).fetchone()[0]
        if remaining <= 1:
            raise LastApprover(merchant_id)
        conn.execute(
            "DELETE FROM approvers WHERE merchant_id = %s AND user_id = %s",
            (merchant_id, user_id),
        )
