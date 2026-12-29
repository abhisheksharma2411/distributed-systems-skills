from psycopg_pool import ConnectionPool

# db.internal is a CNAME that points to the current primary. TTL 30 seconds.
pool = ConnectionPool(
    "host=db.internal dbname=booking user=booking",
    min_size=10,
    max_size=10,
    max_lifetime=7 * 24 * 3600,  # reconnecting is slow, so keep connections for a week
    open=True,
)


def execute(sql: str, *args) -> None:
    with pool.connection(timeout=5) as conn:
        conn.execute(sql, args)
