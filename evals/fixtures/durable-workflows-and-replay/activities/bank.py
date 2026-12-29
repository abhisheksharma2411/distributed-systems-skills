from temporalio import activity

import bank  # the bank's client. A transfer takes 3 s on a good day and up to 40 s at month end.
import db


@activity.defn
async def check_sanctions(project: dict) -> None:
    await bank.sanctions_check(project["freelancer"])


@activity.defn
async def hold_deposit(project: dict) -> None:
    info = activity.info()
    await bank.charge(
        project["client"],
        project["amount"],
        idempotency_key=f"{info.workflow_run_id}:{info.activity_id}",
    )


@activity.defn
async def pay_freelancer(project: dict, amount: float) -> None:
    info = activity.info()
    await bank.transfer(
        project["iban"],
        amount,
        idempotency_key=f"{info.workflow_run_id}:{info.activity_id}:{info.attempt}",
    )


@activity.defn
async def bonus_page(quarter: str, offset: int, limit: int) -> list[dict]:
    return await db.bonus_candidates(quarter, offset, limit)


@activity.defn
async def pay_bonus(quarter: str, freelancer: dict) -> None:
    info = activity.info()
    await bank.transfer(
        freelancer["iban"],
        freelancer["bonus"],
        idempotency_key=f"{info.workflow_id}:{info.activity_id}",
    )


@activity.defn
async def invoice_timesheet(client_id: str, timesheet: dict) -> None:
    await db.insert_invoice(client_id, timesheet)


@activity.defn
async def send_statement(project: dict, fee_percent: int, payout: float) -> None:
    await db.queue_statement(project["id"], fee_percent, payout)
