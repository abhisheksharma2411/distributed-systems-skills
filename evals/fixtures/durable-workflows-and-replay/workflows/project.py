"""One workflow per freelance project. It lives from the deposit to the payout,
which is often two or three months. The client pays the full amount at the start,
and the freelancer gets it, less our fee, when the client approves the work."""
from datetime import timedelta

from temporalio import workflow

with workflow.unsafe.imports_passed_through():
    from activities.bank import check_sanctions, hold_deposit, pay_freelancer, send_statement

FEE_PERCENT = 12  # was 10 until release 2026.11.2


@workflow.defn
class ProjectWorkflow:
    def __init__(self) -> None:
        self.approved = False

    @workflow.signal
    def approve(self) -> None:
        self.approved = True

    @workflow.run
    async def run(self, project: dict) -> dict:
        # New in release 2026.11.3
        await workflow.execute_activity(
            check_sanctions, project, start_to_close_timeout=timedelta(seconds=30)
        )
        await workflow.execute_activity(
            hold_deposit,
            project,
            start_to_close_timeout=timedelta(seconds=30),
        )
        await workflow.wait_condition(lambda: self.approved)

        if not project["iban"].startswith(("DE", "FR", "NL", "ES")):
            raise ValueError(f"unsupported IBAN country: {project['iban'][:2]}")

        payout = project["amount"] * (100 - FEE_PERCENT) / 100
        await workflow.execute_activity(
            pay_freelancer,
            args=[project, payout],
            start_to_close_timeout=timedelta(seconds=10),
        )
        await workflow.execute_activity(
            send_statement,
            args=[project, FEE_PERCENT, payout],
            start_to_close_timeout=timedelta(seconds=30),
        )
        return {"project": project["id"], "paid": payout}
