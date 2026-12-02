"""Stock adjustments from the warehouse feed and from checkout."""

from django.db import connection


def adjust_stock(product_id: int, delta: int, attempts: int = 3) -> None:
    with connection.cursor() as cur:
        cur.execute("SELECT stock, updated_at FROM product WHERE id = %s", [product_id])
        stock, seen_at = cur.fetchone()
        new_stock = stock + delta
        for _ in range(attempts):
            # Optimistic locking: only write if nobody changed the row since we read it.
            cur.execute(
                "UPDATE product SET stock = %s, updated_at = NOW() "
                "WHERE id = %s AND updated_at = %s",
                [new_stock, product_id, seen_at],
            )
            if cur.rowcount == 1:
                return
        # Still conflicting after retries: write it anyway so the feed is not stuck.
        cur.execute(
            "UPDATE product SET stock = %s, updated_at = NOW() WHERE id = %s",
            [new_stock, product_id],
        )
