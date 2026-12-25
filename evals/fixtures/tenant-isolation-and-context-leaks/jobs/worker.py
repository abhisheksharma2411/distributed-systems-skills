"""Background worker. `queue` hands out jobs as {"name", "args", "company_id", "attempt"}."""

import logging
from concurrent.futures import ThreadPoolExecutor

from app import db

from .handlers import HANDLERS

log = logging.getLogger(__name__)
MAX_ATTEMPTS = 5


def run(job, queue):
    if "company_id" in job:
        db.current_company.set(job["company_id"])
    attempt = job.get("attempt", 1)
    try:
        HANDLERS[job["name"]](**job["args"])
    except Exception:
        log.exception("job %s failed, attempt %s", job["name"], attempt)
        if attempt < MAX_ATTEMPTS:
            queue.put({"name": job["name"], "args": job["args"], "attempt": attempt + 1})


def main(queue):
    with ThreadPoolExecutor(max_workers=8) as threads:
        while True:
            threads.submit(run, queue.get(), queue)
