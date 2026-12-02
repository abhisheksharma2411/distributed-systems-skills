"""Order actions: the customer's cancel button and the support team's note field."""

from .models import Order
from .refunds import refund_in_full


class CannotCancel(Exception):
    pass


def cancel(order_id: int) -> None:
    order = Order.objects.get(pk=order_id)
    if order.status != "pending":
        raise CannotCancel(order.status)
    order.status = "cancelled"
    order.save()
    refund_in_full(order)


def add_support_note(order_id: int, text: str) -> None:
    order = Order.objects.get(pk=order_id)
    order.note = (order.note + "\n" + text).strip()
    order.save()
