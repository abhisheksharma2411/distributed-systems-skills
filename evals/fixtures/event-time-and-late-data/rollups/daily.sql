-- Daily usage per building, in the building's own time zone. Cron, every night, last 7 days.
-- Built from hourly_usage because readings has 400 million rows.
INSERT INTO daily_usage (building_id, day, wh)
SELECT h.building_id, (h.hour AT TIME ZONE b.tz)::date, sum(h.wh)
FROM hourly_usage h JOIN buildings b ON b.id = h.building_id
WHERE (h.hour AT TIME ZONE b.tz)::date >= (now() AT TIME ZONE b.tz)::date - 7
GROUP BY 1, 2
ON CONFLICT (building_id, day) DO UPDATE SET wh = EXCLUDED.wh;
