"""Nightly maintenance, run from cron on the admin host."""

from orders.db import engine


def expire_stale_orders():
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "UPDATE orders SET status = 'expired' "
            "WHERE status = 'pending' AND created_at < UTC_TIMESTAMP() - INTERVAL 2 DAY"
        )


def erase_customer(customer_id):
    """GDPR erasure."""
    with engine.begin() as conn:
        conn.exec_driver_sql("DELETE FROM orders WHERE customer_id = %s", (customer_id,))
        conn.exec_driver_sql("DELETE FROM customers WHERE id = %s", (customer_id,))
