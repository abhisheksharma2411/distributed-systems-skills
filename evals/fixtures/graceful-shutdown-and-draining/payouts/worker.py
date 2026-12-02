"""Settles merchant balances from the settlement queue (SQS)."""

import json
import threading
import time

import boto3

from .audit import AuditBatcher
from .bank import send_transfer

QUEUE_URL = "https://sqs.eu-west-1.amazonaws.com/123456789012/settlements"
sqs = boto3.client("sqs")

# Audit events are batched and posted to the audit service every 5 seconds.
audit = AuditBatcher(flush_every_seconds=5)
threading.Thread(target=audit.run_forever, daemon=True).start()


def main() -> None:
    while True:
        response = sqs.receive_message(
            QueueUrl=QUEUE_URL,
            MaxNumberOfMessages=10,
            WaitTimeSeconds=20,
            VisibilityTimeout=900,
        )
        for message in response.get("Messages", []):
            settlement = json.loads(message["Body"])
            transfer = send_transfer(
                settlement["merchant_id"],
                settlement["amount_cents"],
                reference=settlement["settlement_id"],
            )
            audit.add({"event": "settlement.paid", "transfer_id": transfer.id})
            sqs.delete_message(QueueUrl=QUEUE_URL, ReceiptHandle=message["ReceiptHandle"])
        time.sleep(1)


if __name__ == "__main__":
    main()
