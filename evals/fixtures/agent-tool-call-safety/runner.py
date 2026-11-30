"""Agent runner for the support queue."""

from __future__ import annotations

from .agent import Agent
from .support_tools import email_customer, get_order, issue_refund, new_run_id
from .transcripts import TranscriptStore

transcripts = TranscriptStore()

agent = Agent(
    model="support-large",
    tools=[get_order, issue_refund, email_customer],
    parallel_tool_calls=True,
    # Long tickets blow the context window; summarise older turns instead of failing.
    compact_at_tokens=80_000,
    max_step_retries=0,  # we don't retry, so nothing runs twice
)


def work_ticket(ticket) -> None:
    run_id = new_run_id()
    result = agent.run(
        run_id=run_id,
        ticket_id=ticket.id,
        instructions=ticket.instructions,
        history=transcripts.load(ticket.id),  # resume where we left off after a deploy
    )
    # The transcript is our audit trail of what the agent did.
    transcripts.save(ticket.id, result.messages)
