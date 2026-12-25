"""Hourly usage per building. Cron, five minutes past every hour."""

import logging

log = logging.getLogger(__name__)

UPSERT = """
INSERT INTO hourly_usage (building_id, hour, wh)
SELECT m.building_id, date_trunc('hour', r.measured_at, 'UTC'), sum(r.wh)
FROM readings r JOIN meters m ON m.id = r.meter_id
WHERE r.measured_at >= %s
GROUP BY 1, 2
ON CONFLICT (building_id, hour) DO UPDATE SET wh = EXCLUDED.wh
"""


def run(conn):
    # Start again from the newest hour we have: it was incomplete last time.
    # Recomputing it makes a re-run harmless.
    start = conn.execute("SELECT coalesce(max(hour), '2020-01-01') FROM hourly_usage").fetchone()[0]
    written = conn.execute(UPSERT, (start,)).rowcount
    conn.commit()
    log.info("hourly usage from %s: %d rows", start, written)
