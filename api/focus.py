import json
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from .analytics import local_midnight
from .database import utc_text
from .models import TaskTitle


TimerMode = Literal["focus", "short_break", "long_break", "stopwatch"]
PlannedMinutes = Annotated[int, Field(strict=True, ge=1, le=240)]
MAX_DURATION_MS = (datetime.max - datetime.min) // timedelta(milliseconds=1)
DurationMs = Annotated[int, Field(strict=True, ge=0, le=MAX_DURATION_MS)]


def timestamp_input(value: object) -> datetime:
    try:
        if isinstance(value, str):
            text = value[:-1] + "+00:00" if value.endswith("Z") else value
            value = datetime.fromisoformat(text)
        if value.utcoffset() is not None:
            return value.astimezone(timezone.utc)
    except (AttributeError, OverflowError, ValueError):
        pass
    raise ValueError("Use an ISO 8601 timestamp with a UTC offset.")


class ActiveInterval(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start_time: AwareDatetime
    end_time: AwareDatetime

    _timestamp_input = field_validator("start_time", "end_time", mode="before")(timestamp_input)


class FocusSession(ActiveInterval):
    session_id: UUID
    task_id: UUID | None = None
    task_title: TaskTitle | None = None
    planned_minutes: PlannedMinutes | None
    actual_focused_ms: DurationMs
    mode: TimerMode
    status: Literal["completed", "ended"]
    active_intervals: list[ActiveInterval]

    @model_validator(mode="after")
    def validate_session(self) -> "FocusSession":
        if self.end_time < self.start_time:
            raise ValueError("The end time cannot precede the start time.")
        if (self.task_id is None and self.task_title is not None) or (
            self.mode not in ("focus", "stopwatch") and self.task_id is not None
        ):
            raise ValueError("Only focus sessions can have an associated task.")
        elapsed = timedelta()
        previous_end = self.start_time
        for interval in self.active_intervals:
            if not previous_end <= interval.start_time < interval.end_time <= self.end_time:
                raise ValueError("Active intervals must be ordered, disjoint, and within the session.")
            elapsed += interval.end_time - interval.start_time
            previous_end = interval.end_time
        if self.mode == "stopwatch":
            if self.planned_minutes is not None or self.status != "completed":
                raise ValueError("A stopwatch has no planned duration and is completed when stopped.")
        else:
            if self.planned_minutes is None:
                raise ValueError("Countdown timers require a planned duration.")
            planned = timedelta(minutes=self.planned_minutes)
            if elapsed > planned or (self.status == "completed" and elapsed != planned):
                raise ValueError("Active time must match the planned time for a completed session.")
        focused = elapsed if self.mode in ("focus", "stopwatch") else timedelta()
        if focused != timedelta(milliseconds=self.actual_focused_ms):
            raise ValueError("Actual focused time must match the active intervals for focus and stopwatch sessions.")
        return self


class FocusHistory(BaseModel):
    today_focus_ms: int
    today_completed_focus: int
    focus_since_long_break: int
    task_focus_ms: dict[UUID, int]
    sessions: list[FocusSession]
    has_more: bool


def initialize_focus(path: Path) -> None:
    with closing(sqlite3.connect(path)) as connection, connection:
        # Reserve the write lock so concurrent startups cannot both try to migrate.
        connection.execute("BEGIN IMMEDIATE")
        legacy = any(
            column[1] == "planned_minutes" and column[3]
            for column in connection.execute("PRAGMA table_info(focus_sessions)")
        )
        if legacy:
            connection.execute("ALTER TABLE focus_sessions RENAME TO legacy_focus_sessions")
        # Task IDs are historical references. Deleting a task leaves the session and title intact.
        connection.execute("""
            CREATE TABLE IF NOT EXISTS focus_sessions (
                session_id TEXT PRIMARY KEY NOT NULL,
                task_id TEXT,
                task_title TEXT,
                start_time TEXT NOT NULL,
                end_time TEXT NOT NULL CHECK (end_time >= start_time),
                planned_minutes INTEGER,
                actual_focused_ms INTEGER NOT NULL CHECK (actual_focused_ms >= 0),
                mode TEXT NOT NULL CHECK (mode IN ('focus', 'short_break', 'long_break', 'stopwatch')),
                status TEXT NOT NULL CHECK (status IN ('completed', 'ended')),
                active_intervals TEXT NOT NULL,
                CHECK (
                    (mode = 'stopwatch' AND planned_minutes IS NULL AND status = 'completed')
                    OR (mode <> 'stopwatch' AND planned_minutes IS NOT NULL AND planned_minutes BETWEEN 1 AND 240)
                )
            )
        """)
        if legacy:
            connection.execute("""
                INSERT INTO focus_sessions (
                    session_id, task_id, task_title, start_time, end_time, planned_minutes,
                    actual_focused_ms, mode, status, active_intervals
                )
                SELECT session_id, task_id, task_title, start_time, end_time, planned_minutes,
                       actual_focused_ms, mode, status, active_intervals
                FROM legacy_focus_sessions
            """)
            connection.execute("DROP TABLE legacy_focus_sessions")
        connection.execute("CREATE INDEX IF NOT EXISTS focus_by_end ON focus_sessions (end_time, session_id)")


def read_session(row: sqlite3.Row) -> FocusSession:
    values = dict(row)
    values["active_intervals"] = json.loads(values["active_intervals"])
    return FocusSession(**values)


def save_session(path: Path, session: FocusSession) -> FocusSession:
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.row_factory = sqlite3.Row
        connection.execute("""
            INSERT INTO focus_sessions (
                session_id, task_id, task_title, start_time, end_time, planned_minutes,
                actual_focused_ms, mode, status, active_intervals
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (session_id) DO NOTHING
        """, (
            str(session.session_id), str(session.task_id) if session.task_id else None,
            session.task_title, utc_text(session.start_time), utc_text(session.end_time),
            session.planned_minutes, session.actual_focused_ms, session.mode, session.status,
            json.dumps([{"start_time": utc_text(item.start_time), "end_time": utc_text(item.end_time)}
                        for item in session.active_intervals]),
        ))
        row = connection.execute("SELECT * FROM focus_sessions WHERE session_id = ?",
                                 (str(session.session_id),)).fetchone()
        saved = read_session(row)
        if saved != session:
            raise HTTPException(409, "This session ID already has different saved data.")
        return saved


def read_history(path: Path, limit: int, offset: int, now: datetime) -> FocusHistory:
    today = now.date()
    start = local_midnight(today)
    end = local_midnight(today + timedelta(days=1))
    with closing(sqlite3.connect(path)) as connection:
        connection.row_factory = sqlite3.Row
        connection.execute("BEGIN")
        recent = connection.execute("""
            SELECT * FROM focus_sessions ORDER BY end_time DESC, session_id DESC LIMIT ? OFFSET ?
        """, (limit + 1, offset)).fetchall()
        task_totals = connection.execute("""
            SELECT task_id, SUM(actual_focused_ms) AS total FROM focus_sessions
            WHERE mode IN ('focus', 'stopwatch') AND task_id IS NOT NULL GROUP BY task_id
        """).fetchall()
        counts = connection.execute("""
            SELECT COUNT(*) AS total FROM focus_sessions
            WHERE status = 'completed' AND end_time >= ? AND end_time < ?
              AND (mode = 'focus' OR (mode = 'stopwatch' AND actual_focused_ms > 0))
        """, (utc_text(start), utc_text(end))).fetchone()
        streak = connection.execute("""
            SELECT COUNT(*) AS total FROM focus_sessions
            WHERE mode = 'focus' AND status = 'completed'
              AND end_time > COALESCE(
                  (SELECT MAX(end_time) FROM focus_sessions WHERE mode = 'long_break' AND status = 'completed'), ''
              )
        """).fetchone()
        today_rows = connection.execute("""
            SELECT * FROM focus_sessions WHERE mode IN ('focus', 'stopwatch') AND end_time > ? AND start_time < ?
        """, (utc_text(start), utc_text(end))).fetchall()

    total = timedelta()
    for row in today_rows:
        for interval in read_session(row).active_intervals:
            total += max(timedelta(), min(interval.end_time, end) - max(interval.start_time, start))
    return FocusHistory(
        today_focus_ms=total // timedelta(milliseconds=1),
        today_completed_focus=counts["total"],
        focus_since_long_break=streak["total"],
        task_focus_ms={UUID(row["task_id"]): row["total"] for row in task_totals},
        sessions=[read_session(row) for row in recent[:limit]],
        has_more=len(recent) > limit,
    )


def focus_router(path: Path) -> APIRouter:
    router = APIRouter(prefix="/focus")

    @router.put("/sessions/{session_id}")
    def store_focus_session(session_id: UUID, session: FocusSession) -> FocusSession:
        if session.session_id != session_id:
            raise HTTPException(422, "Session ID must match the URL.")
        return save_session(path, session)

    @router.get("/history")
    def focus_history(
        limit: Annotated[int, Query(ge=1, le=100)] = 20,
        offset: Annotated[int, Query(ge=0, le=2_147_483_647)] = 0,
    ) -> FocusHistory:
        return read_history(path, limit, offset, datetime.now())

    return router
