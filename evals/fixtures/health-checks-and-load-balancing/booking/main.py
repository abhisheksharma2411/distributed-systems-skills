import threading

from fastapi import FastAPI

from booking import calendar_cache, db, documents, health, search

app = FastAPI()
app.include_router(health.router)


@app.on_event("startup")
def startup() -> None:
    # Loads the calendars of all practices, about a minute. Until then every request
    # for a practice reads them from the database, which takes 2 to 6 seconds.
    threading.Thread(target=calendar_cache.load_all, daemon=True).start()


@app.get("/practices/{practice_id}/slots")
def slots(practice_id: str) -> list[dict]:
    return search.free_slots(practice_id, calendar_cache.get(practice_id))


@app.post("/practices/{practice_id}/bookings")
def book(practice_id: str, booking: dict) -> dict:
    # The confirmation is written to the local disk first, and uploaded later.
    path = documents.write_confirmation(practice_id, booking)
    db.execute("INSERT INTO bookings (practice_id, body, pdf) VALUES (%s, %s, %s)",
               practice_id, booking, path)
    return {"status": "booked"}
