"""Audit trail. Events are written in batches so that requests do not wait for them."""

import asyncio

from . import db

_events: asyncio.Queue = asyncio.Queue()
_writer = None


async def record(actor, action):
    global _writer
    if _writer is None:
        _writer = asyncio.create_task(_write_batches())
    await _events.put((actor, action))


async def _write_batches():
    while True:
        batch = [await _events.get()]
        await asyncio.sleep(0.2)
        while not _events.empty():
            batch.append(_events.get_nowait())
        await asyncio.to_thread(_insert, batch)


def _insert(batch):
    with db.connection() as conn, conn.cursor() as cur:
        cur.executemany("INSERT INTO audit_events (actor, action) VALUES (%s, %s)", batch)
