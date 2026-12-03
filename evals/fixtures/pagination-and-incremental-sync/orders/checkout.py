from orders.db import Session
from orders.mail import mailer
from orders.models import Order
from orders.payments import provider


def checkout(cart):
    with Session.begin() as session:
        order = Order(merchant_id=cart.merchant_id, customer_id=cart.customer_id,
                      total=cart.total, status="pending")
        session.add(order)
        session.flush()  # get the id for the payment reference
        charge = provider.charge(amount=cart.total, reference=f"order-{order.id}")
        order.status = "paid" if charge.succeeded else "failed"
        session.flush()
        # Sent before commit so a failed send rolls the order back. Usually
        # under a second; 20-40s when the mail relay is degraded.
        mailer.send_receipt(order)
    return order
