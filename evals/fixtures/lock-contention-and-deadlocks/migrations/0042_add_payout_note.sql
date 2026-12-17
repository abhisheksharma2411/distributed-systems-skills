-- Free-text note for support on a payout. Nullable, no default, so this is a
-- catalog-only change and needs no maintenance window.
ALTER TABLE payouts ADD COLUMN note text;
