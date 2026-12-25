-- Run by the minute-load consumer for each message.
INSERT INTO minute_load (building_id, minute, wh) VALUES (:building_id, :minute, :wh);

-- The live chart.
SELECT minute, sum(wh) AS wh FROM minute_load
WHERE building_id = :building_id AND minute >= now() - interval '6 hours'
GROUP BY minute ORDER BY minute;
