"""Connection pool and transaction helpers shared by every module."""

import random
import time

from psycopg.errors import DeadlockDetected, SerializationFailure
from psycopg_pool import ConnectionPool

pool = ConnectionPool("postgresql://app@db-primary:5432/merchants")


def transaction(isolation="READ COMMITTED"):
    """Usage: with transaction("REPEATABLE READ") as conn: ..."""
    return _Tx(isolation)


class _Tx:
    def __init__(self, isolation):
        self.isolation = isolation

    def __enter__(self):
        self._cm = pool.connection()
        self.conn = self._cm.__enter__()
        self._tx = self.conn.transaction()
        self._tx.__enter__()
        self.conn.execute(f"SET TRANSACTION ISOLATION LEVEL {self.isolation}")
        return self.conn

    def __exit__(self, *exc):
        try:
            return self._tx.__exit__(*exc)
        finally:
            self._cm.__exit__(*exc)


def run_serializable(work, *args, attempts=5):
    """Run work(conn, *args) at SERIALIZABLE, retrying serialization failures."""
    for attempt in range(attempts):
        try:
            with transaction("SERIALIZABLE") as conn:
                return work(conn, *args)
        except (SerializationFailure, DeadlockDetected):
            if attempt == attempts - 1:
                raise
            time.sleep(random.uniform(0, 0.05 * 2 ** attempt))
