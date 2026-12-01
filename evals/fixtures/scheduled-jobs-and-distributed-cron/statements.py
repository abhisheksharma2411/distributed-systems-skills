"""Daily merchant statement emails, sent from the API service.

The API runs as the `payments-api` Deployment (replicas: 3, gunicorn with
4 workers each). The scheduler starts with the app.
"""

from apscheduler.schedulers.background import BackgroundScheduler

from payments.api import create_app
from payments.statements import build_and_email_all

app = create_app()

scheduler = BackgroundScheduler(timezone="UTC")
scheduler.add_job(build_and_email_all, "cron", hour=6, minute=0)
scheduler.start()
