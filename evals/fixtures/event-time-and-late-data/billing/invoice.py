"""Monthly invoice for a building. Sent on the 1st, and shown on demand in the portal."""

INVOICE = """
SELECT sum(h.wh) / 1000.0 AS kwh, round(sum(h.wh) / 1000.0 * t.cents_per_kwh) AS cents
FROM hourly_usage h
JOIN buildings b ON b.id = h.building_id
JOIN tariffs t ON t.building_id = h.building_id
WHERE h.building_id = %(building)s
  AND h.hour >= %(month)s::date::timestamp AT TIME ZONE b.tz
  AND h.hour < (%(month)s::date + interval '1 month')::timestamp AT TIME ZONE b.tz
GROUP BY t.cents_per_kwh
"""


def invoice(conn, building_id, month):
    """The invoice for the month starting on `month`. Always computed from current data."""
    kwh, cents = conn.execute(INVOICE, {"building": building_id, "month": month}).fetchone()
    return {"building": building_id, "month": month, "kwh": kwh, "cents": int(cents)}
