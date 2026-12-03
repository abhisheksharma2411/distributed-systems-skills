from flask import Blueprint, jsonify, request

from orders.db import replica

bp = Blueprint("orders", __name__)


@bp.get("/v1/customers/<int:customer_id>/orders")
def customer_orders(customer_id):
    page = int(request.args.get("page", 1))
    per_page = min(int(request.args.get("per_page", 20)), 100)
    rows = replica.execute(
        "SELECT id, status, total, created_at FROM orders WHERE customer_id = %s "
        "ORDER BY created_at DESC LIMIT %s OFFSET %s",
        (customer_id, per_page, (page - 1) * per_page),
    ).fetchall()
    return jsonify(orders=[dict(r) for r in rows], next_page=page + 1 if rows else None)


@bp.get("/v1/merchants/<int:merchant_id>/orders")
def merchant_orders(merchant_id):
    """Dashboard list, most recently changed first."""
    after = request.args.get("after")  # updated_at of the last row shown
    rows = replica.execute(
        "SELECT id, status, total, updated_at FROM orders WHERE merchant_id = %s "
        + ("AND updated_at < %s " if after else "")
        + "ORDER BY updated_at DESC LIMIT 50",
        (merchant_id, after) if after else (merchant_id,),
    ).fetchall()
    return jsonify(orders=[dict(r) for r in rows],
                   after=str(rows[-1]["updated_at"]) if rows else None)
