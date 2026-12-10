CREATE TABLE merchants (
    id              bigserial PRIMARY KEY,
    name            text NOT NULL,
    bank_account    bytea NOT NULL,          -- encrypted by the app
    fee_bps         int NOT NULL,
    updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payouts (
    id              bigserial PRIMARY KEY,   -- sent to the bank as client_reference
    merchant_id     bigint NOT NULL REFERENCES merchants (id),
    amount          numeric(12, 2) NOT NULL,
    status          text NOT NULL,           -- approved, sent, settled, failed
    bank_ref        text,
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE outbox (
    id              bigserial PRIMARY KEY,
    topic           text NOT NULL,
    payload         jsonb NOT NULL,
    published_at    timestamptz
);

-- Customers whose personal data was erased on request (GDPR article 17).
CREATE TABLE erasure_log (
    customer_ref    text PRIMARY KEY,
    erased_at       timestamptz NOT NULL DEFAULT now()
);
