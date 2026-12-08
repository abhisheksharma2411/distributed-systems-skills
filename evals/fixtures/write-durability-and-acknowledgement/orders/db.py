"""MongoDB access for orders."""

import os

from pymongo import MongoClient

# mongodb://m1,m2,m3/?replicaSet=rs0&w=1 -- w=1 keeps checkout inside its
# latency budget.
client = MongoClient(os.environ["MONGO_URL"])
orders = client.shop.orders
