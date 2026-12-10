import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from .models import SessionCreate, SessionRecord


DEFAULT_DB_PATH = Path(__file__).resolve().parent / "data" / "focuslens.sqlite3"


def utc_text(value: datetime) -> str:
    """Use a fixed-width UTC format so SQLite can compare timestamps as text."""
    return value.astimezone(timezone.utc).isoformat(timespec="microseconds")


def session_values(session: SessionCreate) -> tuple:
    return (
        session.session_id, session.app_name, utc_text(session.start_time),
        utc_text(session.end_time), session.duration_seconds,
    )


def initialize_database(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS application_usage_sessions (
                session_id TEXT PRIMARY KEY NOT NULL,
                app_name TEXT NOT NULL,
                start_time TEXT NOT NULL,
                end_time TEXT NOT NULL CHECK (end_time > start_time),
                duration_seconds REAL NOT NULL CHECK (duration_seconds > 0),
                created_at TEXT NOT NULL
            )
        """)


def insert_session(path: Path, session: SessionCreate) -> SessionRecord | None:
    created_at = datetime.now(timezone.utc)
    with closing(sqlite3.connect(path)) as connection, connection:
        result = connection.execute("""
            INSERT INTO application_usage_sessions
                (session_id, app_name, start_time, end_time, duration_seconds, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT (session_id) DO NOTHING
        """, (*session_values(session), utc_text(created_at)))
        if result.rowcount == 0:
            return None
    return SessionRecord(**session.model_dump(), created_at=created_at)


def session_matches(path: Path, session: SessionCreate) -> bool:
    with closing(sqlite3.connect(path)) as connection:
        match = connection.execute("""
            SELECT 1 FROM application_usage_sessions
            WHERE session_id = ? AND app_name = ? AND start_time = ?
                AND end_time = ? AND duration_seconds = ?
        """, session_values(session)).fetchone()
        return match is not None


def list_sessions(
    path: Path, *, interval: tuple[datetime, datetime] | None = None
) -> list[SessionRecord]:
    query = "SELECT * FROM application_usage_sessions"
    parameters = ()
    if interval is not None:
        start, end = interval
        query += " WHERE end_time > ? AND start_time < ?"
        parameters = (utc_text(start), utc_text(end))
    query += " ORDER BY start_time DESC, session_id"
    with closing(sqlite3.connect(path)) as connection:
        connection.row_factory = sqlite3.Row
        sessions = []
        for row in connection.execute(query, parameters):
            record = dict(row)
            record["created_at"] = datetime.fromisoformat(record["created_at"])
            sessions.append(SessionRecord(**record))
        return sessions
