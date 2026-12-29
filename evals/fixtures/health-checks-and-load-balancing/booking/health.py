"""Both probes use the same checks, so they can never disagree."""
from fastapi import APIRouter, HTTPException

from booking import db, search, sms

router = APIRouter()


def check_dependencies() -> None:
    db.execute("SELECT 1")
    search.ping()
    sms.ping()  # reminders


@router.get("/healthz")
def healthz() -> dict:
    try:
        check_dependencies()
    except Exception as exc:
        raise HTTPException(503, f"unhealthy: {exc}") from exc
    return {"status": "ok"}


@router.get("/ready")
def ready() -> dict:
    return healthz()
