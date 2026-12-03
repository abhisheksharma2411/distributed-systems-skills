import json

import boto3
from sqlalchemy import create_engine

_secret = json.loads(
    boto3.client("secretsmanager").get_secret_value(SecretId="payouts/db")["SecretString"]
)

engine = create_engine(
    f"postgresql+psycopg://{_secret['username']}:{_secret['password']}"
    f"@{_secret['host']}:{_secret['port']}/{_secret['dbname']}",
    pool_size=10,
    pool_pre_ping=True,
)
