"""Courier pickup bookings. Called by the dispatch planner."""

from .db import transaction


class SlotFull(Exception):
    pass


def book_pickup(slot_id, courier_id):
    with transaction() as conn:
        capacity = conn.execute(
            "SELECT capacity FROM pickup_slots WHERE id = %s", (slot_id,)
        ).fetchone()[0]
        booked = conn.execute(
            "SELECT count(*) FROM pickup_bookings WHERE slot_id = %s", (slot_id,)
        ).fetchone()[0]
        if booked >= capacity:
            raise SlotFull(slot_id)
        conn.execute(
            "INSERT INTO pickup_bookings (slot_id, courier_id) VALUES (%s, %s)",
            (slot_id, courier_id),
        )
