"""Loyalty points: the read side.

`member_balances` is what the app and the statement email read. It is built
by following the events table in global order, and can be rebuilt from
scratch with `rebuild()` whenever the projection logic changes.
"""

import logging
import time

from db import pg
from config import settings
from notifications import send_email

log = logging.getLogger(__name__)
BATCH = 500


def handle(event):
    data = event["data"]
    if event["type"] == "PointsEarned":
        points = (data["amount"] // 100) * settings.EARN_RATE
        pg.execute(
            "INSERT INTO member_balances (member_id, points) VALUES (%s, %s) "
            "ON CONFLICT (member_id) DO UPDATE SET points = member_balances.points + EXCLUDED.points",
            data["member_id"], points,
        )
    elif event["type"] == "PointsRedeemed":
        pg.execute(
            "UPDATE member_balances SET points = points - %s WHERE member_id = %s",
            data["points"], data["member_id"],
        )
        send_email(data["member_id"], "reward_redeemed", reward_id=data["reward_id"])
    elif event["type"] == "PointsExpired":
        pg.execute(
            "UPDATE member_balances SET points = points - %s WHERE member_id = %s",
            data["points"], data["member_id"],
        )


def run_forever():
    """Follow the events table. `global_position` is a BIGSERIAL, so it only goes up."""
    while True:
        checkpoint = pg.fetch_value(
            "SELECT position FROM projection_checkpoints WHERE name = 'member_balances'"
        ) or 0
        events = pg.fetch_all(
            "SELECT global_position, type, data FROM events "
            "WHERE global_position > %s ORDER BY global_position LIMIT %s",
            checkpoint, BATCH,
        )
        if not events:
            time.sleep(0.5)
            continue
        for event in events:
            handle(event)
        pg.execute(
            "UPDATE projection_checkpoints SET position = %s WHERE name = 'member_balances'",
            events[-1]["global_position"],
        )


def rebuild():
    """Rebuild balances from the full history. Safe to run at any time: events are the source of truth."""
    log.info("rebuilding member_balances")
    pg.execute("TRUNCATE member_balances")
    pg.execute("UPDATE projection_checkpoints SET position = 0 WHERE name = 'member_balances'")
    # run_forever() on the projector picks up from position 0 and replays everything.
