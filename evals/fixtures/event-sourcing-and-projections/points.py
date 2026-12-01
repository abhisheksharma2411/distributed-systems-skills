"""Loyalty points: the write side.

Every change to a member's points is an event on the stream `member-<id>`.
The balance a member sees in the app comes from the projection in
projections.py; this module only decides and appends.
"""

from dataclasses import dataclass, field

from db import pg
from config import settings

SNAPSHOT_EVERY = 100


@dataclass
class Member:
    member_id: str
    version: int = 0
    points: int = 0
    redeemed_rewards: set = field(default_factory=set)

    def apply(self, event):
        data = event["data"]
        if event["type"] == "PointsEarned":
            # Points are earned per dollar of eligible spend.
            self.points += (data["amount"] // 100) * settings.EARN_RATE
        elif event["type"] == "PointsRedeemed":
            self.points -= data["points"]
            self.redeemed_rewards.add(data["reward_id"])
        elif event["type"] == "PointsExpired":
            self.points -= data["points"]
        self.version = event["version"]


def load(member_id):
    member = Member(member_id)
    snap = pg.fetch_one(
        "SELECT state, version FROM member_snapshots WHERE member_id = %s", member_id
    )
    if snap:
        member.points = snap["state"]["points"]
        member.redeemed_rewards = set(snap["state"]["redeemed_rewards"])
        member.version = snap["version"]
    for event in pg.fetch_all(
        "SELECT type, data, version FROM events "
        "WHERE stream_id = %s AND version > %s ORDER BY version",
        f"member-{member_id}", member.version,
    ):
        member.apply(event)
    return member


def append(stream_id, events):
    """Append events to a stream. Versions continue from the stream's last one."""
    with pg.transaction() as tx:
        last = tx.fetch_value(
            "SELECT COALESCE(MAX(version), 0) FROM events WHERE stream_id = %s", stream_id
        )
        for i, e in enumerate(events, start=1):
            tx.execute(
                "INSERT INTO events (stream_id, version, type, data) VALUES (%s, %s, %s, %s)",
                stream_id, last + i, e["type"], e["data"],
            )


def redeem(member_id, reward_id, cost):
    member = load(member_id)
    if member.points < cost:
        raise ValueError("insufficient points")
    append(f"member-{member_id}", [
        {"type": "PointsRedeemed",
         "data": {"member_id": member_id, "reward_id": reward_id, "points": cost}},
    ])
    if (member.version + 1) % SNAPSHOT_EVERY == 0:
        save_snapshot(load(member_id))


def save_snapshot(member):
    pg.execute(
        "INSERT INTO member_snapshots (member_id, state, version) VALUES (%s, %s, %s) "
        "ON CONFLICT (member_id) DO UPDATE SET state = EXCLUDED.state, version = EXCLUDED.version",
        member.member_id,
        {"points": member.points, "redeemed_rewards": sorted(member.redeemed_rewards)},
        member.version,
    )
