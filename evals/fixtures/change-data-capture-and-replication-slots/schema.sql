-- commerce database
CREATE TABLE orders (
    id           bigint PRIMARY KEY,
    merchant_id  bigint NOT NULL,
    status       text NOT NULL,
    total        bigint NOT NULL,          -- minor units
    discount     integer NOT NULL DEFAULT 0,
    items        jsonb NOT NULL,           -- line items, often 5-40 kB
    updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payments (
    id           bigint PRIMARY KEY,
    order_id     bigint NOT NULL REFERENCES orders (id),
    merchant_id  bigint NOT NULL,
    amount       bigint NOT NULL,
    status       text NOT NULL,            -- authorised, captured, refunded
    updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ledger_entries (
    id           bigserial PRIMARY KEY,
    merchant_id  bigint NOT NULL,
    payment_id   bigint REFERENCES payments (id),
    kind         text NOT NULL,            -- capture, refund, fee, payout
    amount       bigint NOT NULL,          -- signed, minor units
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE PUBLICATION debezium_orders FOR TABLE orders, payments, ledger_entries;

-- payouts database
-- CREATE TABLE payouts (id bigint PRIMARY KEY, merchant_id bigint, amount bigint, status text);
-- CREATE PUBLICATION debezium_payouts FOR TABLE payouts;
