"""Connection pool shared by the API and the workers."""

from contextlib import contextmanager

from psycopg_pool import ConnectionPool

pool = ConnectionPool(
    "postgresql://app@db-primary/payments",
    min_size=5,
    max_size=20,
    timeout=30,
)


@contextmanager
def transaction():
    with pool.connection() as conn:
        with conn.transaction():
            yield conn
