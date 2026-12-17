CREATE TABLE merchants (
    id          bigint PRIMARY KEY,
    name        text NOT NULL,
    settled_to  date
);

CREATE TABLE accounts (
    id       bigint PRIMARY KEY,           -- 1 is the platform fee account
    owner    text NOT NULL,
    balance  bigint NOT NULL               -- minor units
);

CREATE TABLE wallets (
    id       bigint PRIMARY KEY,
    merchant_id bigint NOT NULL REFERENCES merchants (id),
    balance  bigint NOT NULL CHECK (balance >= 0)
);

CREATE TABLE charges (
    id          bigserial PRIMARY KEY,
    merchant_id bigint NOT NULL REFERENCES merchants (id),
    amount      bigint NOT NULL,
    fee         bigint NOT NULL,
    status      text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payouts (
    id          bigserial PRIMARY KEY,
    merchant_id bigint NOT NULL REFERENCES merchants (id),
    amount      bigint NOT NULL,
    status      text NOT NULL DEFAULT 'ready',  -- ready, sent, failed
    bank_ref    text,
    created_at  timestamptz NOT NULL DEFAULT now()
);
