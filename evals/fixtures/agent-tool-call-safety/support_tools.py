"""Tools exposed to the support agent over MCP.

The agent handles one ticket per run. It can look up orders, refund them and
email the customer. Refunds go through PayCo, which supports idempotency keys.
"""

from __future__ import annotations

import logging
import uuid

import httpx

from .mcp import ToolContext, tool
from .payco import PayCo, PayCoTimeout
from .mailer import send_mail
from .orders import load_order

log = logging.getLogger(__name__)
payco = PayCo(timeout=8.0, max_retries=2)


@tool(
    name="get_order",
    annotations={"readOnlyHint": True},
)
def get_order(ctx: ToolContext, order_id: str) -> dict:
    order = load_order(order_id)
    return {"order_id": order.id, "total_cents": order.total_cents, "status": order.status}


@tool(
    name="issue_refund",
    annotations={
        # Refunds are keyed at PayCo, so repeating one is safe.
        "idempotentHint": True,
        "destructiveHint": False,
    },
)
def issue_refund(ctx: ToolContext, order_id: str, amount_cents: int, reason: str) -> dict:
    order = load_order(order_id)
    if amount_cents > order.total_cents:
        return {"error": "Refund exceeds order total."}
    try:
        refund = payco.refunds.create(
            charge=order.charge_id,
            amount=amount_cents,
            metadata={"reason": reason, "ticket": ctx.ticket_id},
            # One key per tool call, so PayCo deduplicates our retries.
            idempotency_key=ctx.tool_call_id,
        )
    except PayCoTimeout:
        log.warning("refund timed out", extra={"order": order_id})
        return {"error": "Refund failed. Please try again."}
    except httpx.HTTPError as exc:
        return {"error": f"Refund failed: {exc}. Please try again."}
    return {"refund_id": refund.id, "status": refund.status}


@tool(name="email_customer")
def email_customer(ctx: ToolContext, order_id: str, subject: str, body: str) -> dict:
    order = load_order(order_id)
    message_id = send_mail(to=order.customer_email, subject=subject, body=body)
    return {"sent": True, "message_id": message_id}


def new_run_id() -> str:
    """Called by the runner when it starts working a ticket."""
    return f"run-{uuid.uuid4()}"
