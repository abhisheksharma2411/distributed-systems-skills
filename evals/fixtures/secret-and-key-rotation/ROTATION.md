# Key and password rotation runbook

## Token signing key (quarterly)

1. Generate a new RSA key pair.
2. In Secrets Manager, replace `auth/jwt-private-key` with the new private key
   and `gateway/jwt-public-key` with the new public key.
3. Deploy `auth`, then deploy `gateway`. Both are rolling deploys.

## Field-encryption key (twice a year)

1. Generate a key with `Fernet.generate_key()`.
2. Set `FIELD_KEY_OLD` to the current key and `FIELD_KEY` to the new one.
3. Start the `payouts` deploy and run `python -m vault.reencrypt` at the same
   time, so the data is migrated before the deploy finishes.
4. When the job finishes, remove `FIELD_KEY_OLD`.

## Database password (monthly, automatic)

Secrets Manager rotates `payouts/db` every 30 days with the single-user
rotation function for RDS Postgres. Nothing to do.
