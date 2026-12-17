"""Nightly finance export, 01:10. Streams the day's money tables to S3."""

import psycopg

from . import s3

DSN = "postgresql://reporting@db-primary/payments"
TABLES = ["payouts", "charges", "accounts", "wallets"]


def export(day):
    with psycopg.connect(DSN) as conn:
        # One REPEATABLE READ transaction so every table is read at the same
        # moment and the export balances. Takes 15-25 minutes.
        conn.execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
        for table in TABLES:
            with conn.cursor(name=f"export_{table}") as cur:
                cur.itersize = 10_000
                cur.execute(f"SELECT * FROM {table}")
                s3.upload_rows(f"finance/{day}/{table}.csv", cur)
        conn.execute("COMMIT")
