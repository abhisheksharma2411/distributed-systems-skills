-- For the merchant dashboard. CONCURRENTLY so charges keep flowing during
-- the build; IF NOT EXISTS so a retried deploy is idempotent.
-- runner: no-transaction
CREATE INDEX CONCURRENTLY IF NOT EXISTS charges_merchant_created_idx
    ON charges (merchant_id, created_at);
