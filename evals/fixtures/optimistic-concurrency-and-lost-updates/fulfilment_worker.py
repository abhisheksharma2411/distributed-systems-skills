"""Picks up paid orders and books the courier. Runs as 4 replicas."""

from .courier import book_pickup
from .models import Order


def ship(order_id: int) -> None:
    order = Order.objects.get(pk=order_id)
    if order.status == "pending":
        book_pickup(order)          # takes 2-10 seconds
        order.status = "shipped"
        order.save()
