-- Applied to every shard (Postgres 16). Four shards since launch: shard0..shard3.
-- Everything below is sharded by merchant_id.
CREATE TABLE merchants (
    id           bigint PRIMARY KEY,           -- issued by the signup service, unique everywhere
    owner_email  text NOT NULL UNIQUE,         -- one account per email; password reset looks up by it
    name         text NOT NULL
);

CREATE TABLE orders (
    id           bigserial PRIMARY KEY,
    merchant_id  bigint NOT NULL,              -- no foreign key: imports load orders first
    total        bigint NOT NULL,              -- minor units
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE balances (
    merchant_id  bigint PRIMARY KEY REFERENCES merchants (id),
    amount       bigint NOT NULL DEFAULT 0     -- minor units
);

-- On the config database, not on the shards.
-- CREATE TABLE merchant_overrides (merchant_id bigint PRIMARY KEY, shard int NOT NULL);
