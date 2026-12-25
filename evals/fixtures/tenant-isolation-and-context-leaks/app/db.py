"""Database access for the API and the jobs.

Row-level security filters every table by company, so queries do not need to.
"""

import os
from contextlib import contextmanager
from contextvars import ContextVar

from psycopg_pool import ConnectionPool

# Set by the auth middleware from the verified session, and by the job worker.
current_company: ContextVar = ContextVar("current_company", default=None)

pool = ConnectionPool(
    os.environ["DATABASE_URL"],
    max_size=20,
    kwargs={"autocommit": True, "prepare_threshold": None},  # PgBouncer
    open=True,
)


@contextmanager
def connection():
    with pool.connection() as conn:
        company = current_company.get()
        if company is not None:
            conn.execute("SELECT set_config('app.company_id', %s, false)", (str(company),))
        yield conn
