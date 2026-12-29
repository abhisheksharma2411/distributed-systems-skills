"""One long-lived workflow per client. Every submitted timesheet arrives as a signal."""
from datetime import timedelta

from temporalio import workflow

with workflow.unsafe.imports_passed_through():
    from activities.bank import invoice_timesheet

MAX_PER_RUN = 500


@workflow.defn
class ClientTimesheetsWorkflow:
    def __init__(self) -> None:
        self.pending: list[dict] = []

    @workflow.signal
    def submit(self, timesheet: dict) -> None:
        self.pending.append(timesheet)

    @workflow.run
    async def run(self, client_id: str) -> None:
        for _ in range(MAX_PER_RUN):
            await workflow.wait_condition(lambda: bool(self.pending))
            timesheet = self.pending.pop(0)
            await workflow.execute_activity(
                invoice_timesheet,
                args=[client_id, timesheet],
                start_to_close_timeout=timedelta(minutes=1),
            )
        # Keep the history short.
        workflow.continue_as_new(client_id)
