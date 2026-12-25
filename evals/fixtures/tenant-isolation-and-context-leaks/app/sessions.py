"""Who is this request from? Looked up in Redis on every request."""

import asyncio
import json


class SessionCache:
    """Minimal asyncio Redis client: one GET at a time per connection."""

    def __init__(self, host, port):
        self.host, self.port = host, port
        self._free = []

    async def get(self, key):
        conn = self._free.pop() if self._free else await asyncio.open_connection(self.host, self.port)
        reader, writer = conn
        try:
            raw = key.encode()
            writer.write(b"*2\r\n$3\r\nGET\r\n$%d\r\n%s\r\n" % (len(raw), raw))
            await writer.drain()
            size = int((await reader.readline())[1:])
            if size < 0:
                return None
            return (await reader.readexactly(size + 2))[:-2]
        finally:
            # Always give it back, or the pool leaks connections under load.
            self._free.append(conn)


async def load_session(sessions, session_id, load_from_db):
    """The session's user and company. Falls back to the database when Redis is slow."""
    try:
        raw = await asyncio.wait_for(sessions.get(f"session:{session_id}"), timeout=0.05)
    except asyncio.TimeoutError:
        raw = None
    if raw is None:
        return await load_from_db(session_id)
    return json.loads(raw)
