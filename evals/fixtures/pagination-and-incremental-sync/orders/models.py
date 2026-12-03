from datetime import datetime

from sqlalchemy import BigInteger, Column, DateTime, Integer, Numeric, String

from orders.db import Base


class Order(Base):
    __tablename__ = "orders"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    merchant_id = Column(BigInteger, nullable=False, index=True)
    customer_id = Column(BigInteger, nullable=False, index=True)
    status = Column(String(16), nullable=False, default="pending")
    total = Column(Numeric(12, 2), nullable=False)
    # DATETIME: MySQL stores whole seconds unless a precision is given.
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    updated_at = Column(DateTime, nullable=False, default=datetime.utcnow, onupdate=datetime.utcnow)
    version = Column(Integer, nullable=False, default=1)
