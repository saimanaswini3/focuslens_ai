"""Durably queue completed sessions and deliver them over loopback."""

from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import sqlite3
import sys
from threading import Event, Thread
from uuid import uuid4


BACKEND_PORT = 8000
REQUEST_TIMEOUT = 1
RETRY_SECONDS = 5


def pending_database() -> Path:
    local_data = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    return local_data / "FocusLensAI" / "private_usage" / "pending.sqlite3"


def post_session(payload: str) -> bool:
    # A direct HTTP connection bypasses proxy configuration and never follows redirects.
    with closing(HTTPConnection("127.0.0.1", BACKEND_PORT, timeout=REQUEST_TIMEOUT)) as client:
        client.request("POST", "/sessions", body=payload.encode("utf-8"),
                       headers={"Content-Type": "application/json"})
        with client.getresponse() as response:
            if response.status == 201:
                return True
            if response.status == 409:
                try:
                    detail = json.loads(response.read(4096))
                except ValueError:
                    return False
                return detail == {"detail": "identical session already exists"}
            return False


class SessionDelivery:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path)) as connection, connection:
            connection.execute("""
                CREATE TABLE IF NOT EXISTS pending (
                    session_id TEXT PRIMARY KEY NOT NULL,
                    payload TEXT NOT NULL
                )
            """)
        self.wake = Event()
        self.stopping = Event()
        self.worker = Thread(target=self.run, name="focuslens-delivery", daemon=True)
        self.worker.start()

    def enqueue(self, app: str, started_at: datetime, duration: float) -> None:
        if duration <= 0:
            return
        start = started_at.astimezone(timezone.utc)
        end = start + max(timedelta(seconds=duration), timedelta(microseconds=1))
        session_id = str(uuid4())
        payload = json.dumps({
            "session_id": session_id,
            "app_name": app,
            "start_time": start.isoformat(),
            "end_time": end.isoformat(),
            "duration_seconds": duration,
        })
        with closing(sqlite3.connect(self.path)) as connection, connection:
            connection.execute("INSERT INTO pending VALUES (?, ?)", (session_id, payload))
        self.wake.set()

    def deliver_pending(self) -> bool:
        with closing(sqlite3.connect(self.path)) as connection:
            pending = connection.execute(
                "SELECT session_id, payload FROM pending ORDER BY rowid"
            ).fetchall()
        all_delivered = True
        for session_id, payload in pending:
            try:
                delivered = post_session(payload)
            except (OSError, HTTPException):
                return False
            if delivered:
                with closing(sqlite3.connect(self.path)) as connection, connection:
                    connection.execute("DELETE FROM pending WHERE session_id = ?", (session_id,))
            else:
                # Keep rejected records and allow later records to make progress.
                all_delivered = False
        return all_delivered

    def run(self) -> None:
        warned = False
        while True:
            self.wake.clear()
            final_pass = self.stopping.is_set()
            try:
                delivered = self.deliver_pending()
            except sqlite3.Error:
                delivered = False
            if not delivered and not warned:
                print("Some sessions are pending. Delivery will retry while sharing is enabled.",
                      file=sys.stderr, flush=True)
                warned = True
            elif delivered:
                warned = False
            if final_pass:
                return
            self.wake.wait(RETRY_SECONDS)

    def close(self) -> None:
        self.stopping.set()
        self.wake.set()
        self.worker.join(timeout=REQUEST_TIMEOUT + 0.5)
