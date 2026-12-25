-- Postgres 16
CREATE TABLE buildings (
    id    bigint PRIMARY KEY,
    name  text NOT NULL,
    tz    text NOT NULL                        -- 'America/New_York', 'Asia/Kolkata', ...
);

CREATE TABLE meters (
    id           bigint PRIMARY KEY,
    building_id  bigint NOT NULL REFERENCES buildings (id)
);

-- One row per meter per minute. A meter that is offline keeps its readings and
-- sends them when it is back, for up to 72 hours.
CREATE TABLE readings (
    id           bigserial PRIMARY KEY,
    meter_id     bigint NOT NULL REFERENCES meters (id),
    wh           int NOT NULL,                 -- energy used in that minute
    measured_at  timestamptz NOT NULL,         -- from the meter's own clock
    received_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (meter_id, measured_at)
);
CREATE INDEX ON readings (measured_at);
CREATE INDEX ON readings (received_at);

CREATE TABLE hourly_usage (
    building_id  bigint NOT NULL REFERENCES buildings (id),
    hour         timestamptz NOT NULL,         -- UTC hour
    wh           bigint NOT NULL,
    PRIMARY KEY (building_id, hour)
);

CREATE TABLE daily_usage (
    building_id  bigint NOT NULL REFERENCES buildings (id),
    day          date NOT NULL,                -- the building's local day
    wh           bigint NOT NULL,
    PRIMARY KEY (building_id, day)
);

-- Filled from the minute-load topic by stream/load_minute.sql, one insert per message.
CREATE TABLE minute_load (
    building_id  bigint NOT NULL,
    minute       timestamptz NOT NULL,
    wh           bigint NOT NULL
);

CREATE TABLE tariffs (
    building_id  bigint PRIMARY KEY REFERENCES buildings (id),
    cents_per_kwh numeric NOT NULL
);
