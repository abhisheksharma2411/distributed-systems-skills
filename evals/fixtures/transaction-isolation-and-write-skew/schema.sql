CREATE TABLE merchants (
    id            bigint PRIMARY KEY,
    daily_limit   numeric(12, 2) NOT NULL
);

CREATE TABLE payouts (
    id            bigserial PRIMARY KEY,
    merchant_id   bigint NOT NULL REFERENCES merchants (id),
    day           date NOT NULL,
    amount        numeric(12, 2) NOT NULL CHECK (amount > 0),
    batch_id      bigint
);
CREATE INDEX payouts_merchant_day ON payouts (merchant_id, day);

CREATE TABLE payout_batches (
    id            bigserial PRIMARY KEY,
    merchant_id   bigint NOT NULL REFERENCES merchants (id),
    status        text NOT NULL CHECK (status IN ('open', 'settling', 'settled'))
);
CREATE INDEX payout_batches_merchant ON payout_batches (merchant_id, status);

CREATE TABLE pickup_slots (
    id            bigserial PRIMARY KEY,
    warehouse_id  bigint NOT NULL,
    starts_at     timestamptz NOT NULL,
    capacity      int NOT NULL
);

CREATE TABLE pickup_bookings (
    id            bigserial PRIMARY KEY,
    slot_id       bigint NOT NULL REFERENCES pickup_slots (id),
    courier_id    bigint NOT NULL
);

CREATE TABLE approvers (
    merchant_id   bigint NOT NULL REFERENCES merchants (id),
    user_id       bigint NOT NULL,
    PRIMARY KEY (merchant_id, user_id)
);

-- Wallet balances are the sum of their entries; entries are never updated.
CREATE TABLE wallet_entries (
    id            bigserial PRIMARY KEY,
    wallet_id     bigint NOT NULL,
    amount        numeric(12, 2) NOT NULL,      -- negative for debits
    reason        text NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wallet_entries_wallet ON wallet_entries (wallet_id);

CREATE TABLE transfers (
    id            bigserial PRIMARY KEY,
    wallet_id     bigint NOT NULL,
    amount        numeric(12, 2) NOT NULL,
    bank_ref      text
);
