"""Quarterly loyalty bonuses. A few thousand freelancers, so it continues as new
after every page to keep the history short."""
from datetime import timedelta

from temporalio import workflow

with workflow.unsafe.imports_passed_through():
    from activities.bank import bonus_page, pay_bonus

PAGE = 100


@workflow.defn
class BonusWorkflow:
    @workflow.run
    async def run(self, quarter: str, offset: int = 0) -> None:
        page = await workflow.execute_activity(
            bonus_page, args=[quarter, offset, PAGE], start_to_close_timeout=timedelta(minutes=1)
        )
        for freelancer in page:
            await workflow.execute_activity(
                pay_bonus,
                args=[quarter, freelancer],
                start_to_close_timeout=timedelta(minutes=2),
            )
        if len(page) == PAGE:
            workflow.continue_as_new(args=[quarter, offset + PAGE])
