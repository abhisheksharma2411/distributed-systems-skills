"""Applies pending migrations on deploy, in file-name order."""

import pathlib

import psycopg

DSN = "postgresql://migrator@db-primary/payments"
MIGRATIONS = pathlib.Path(__file__).parent


def apply_all():
    with psycopg.connect(DSN, autocommit=True) as conn:
        # Keep a stuck migration from holding up the deploy forever.
        conn.execute("SET statement_timeout = '60s'")
        conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)"
        )
        done = {r[0] for r in conn.execute("SELECT name FROM schema_migrations")}
        for path in sorted(MIGRATIONS.glob("*.sql")):
            if path.name in done:
                continue
            sql = path.read_text()
            if "runner: no-transaction" in sql:
                conn.execute(sql)
            else:
                with conn.transaction():
                    conn.execute(sql)
            conn.execute(
                "INSERT INTO schema_migrations (name) VALUES (%s)", (path.name,)
            )
