"""Database engine for the API. Imported once per gunicorn worker."""

import os

from sqlalchemy import create_engine

# Ten is plenty for four threads of work; overflow covers bursts so requests
# never wait on the pool.
engine = create_engine(
    os.environ["ORDERS_DB_URL"],
    pool_size=10,
    max_overflow=-1,
    pool_pre_ping=True,
)
