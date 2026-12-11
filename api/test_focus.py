import json
import sqlite3
from contextlib import ExitStack, closing
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from .database import utc_text
from .main import create_app


class FocusTests(TestCase):
    def setUp(self):
        resources = ExitStack()
        self.addCleanup(resources.close)
        directory = Path(resources.enter_context(TemporaryDirectory()))
        self.db_path = directory / "usage.sqlite3"
        self.client = resources.enter_context(TestClient(create_app(self.db_path)))
        self.now = datetime(2026, 12, 11, 12)
        self.midnight = datetime.combine(self.now.date(), time.min).astimezone(timezone.utc)

    def put(self, payload):
        return self.client.put(f"/focus/sessions/{payload['session_id']}", json=payload)

    def history(self, **query):
        with patch("api.focus.datetime", wraps=datetime) as clock:
            clock.now.return_value = self.now
            response = self.client.get("/focus/history", params=query)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def payload(self, start, intervals, end, duration, **fields):
        return {
            "session_id": str(uuid4()), "start_time": start.isoformat(), "end_time": end.isoformat(),
            "planned_minutes": 1, "mode": "focus", "status": "completed", "actual_focused_ms": duration,
            "active_intervals": [
                {"start_time": begins.isoformat(), "end_time": finishes.isoformat()}
                for begins, finishes in intervals
            ],
        } | fields

    def test_pause_midnight_idempotency_and_deleted_task_history(self):
        task = self.client.post("/tasks", json={
            "title": "Review notes", "category": "Study", "priority": "High", "due_date": "2026-12-11",
        }).json()
        midnight = self.midnight
        start = midnight - timedelta(seconds=15)
        resumed = midnight + timedelta(seconds=75)
        end = resumed + timedelta(seconds=45)
        payload = self.payload(start, [(start, midnight), (resumed, end)], end, 60_000,
                               task_id=task["task_id"], task_title=task["title"])
        response = self.put(payload)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.put(payload).json(), response.json())
        self.assertEqual(self.put(payload | {"task_title": "Different snapshot"}).status_code, 409)
        result = self.history()
        self.assertEqual(result["today_focus_ms"], 45_000)
        self.assertEqual(result["today_completed_focus"], 1)
        self.assertEqual(result["task_focus_ms"], {task["task_id"]: 60_000})
        self.assertEqual(len(result["sessions"]), 1)
        self.assertEqual(self.client.delete(f"/tasks/{task['task_id']}").status_code, 204)
        with TestClient(create_app(self.db_path)) as reopened:
            session = reopened.get("/focus/history").json()["sessions"][0]
            self.assertEqual(session["task_title"], "Review notes")
            self.assertEqual(session["task_id"], task["task_id"])

    def test_breaks_early_end_streak_and_pagination(self):
        start = self.midnight + timedelta(minutes=5)
        for index in range(4):
            begins = start + timedelta(minutes=index)
            end = begins + timedelta(minutes=1)
            self.assertEqual(self.put(self.payload(begins, [(begins, end)], end, 60_000)).status_code, 200)
        self.assertEqual(self.history()["focus_since_long_break"], 4)
        start += timedelta(minutes=4)
        end = start + timedelta(minutes=1)
        self.assertEqual(self.put(self.payload(start, [(start, end)], end, 0, mode="long_break")).status_code, 200)
        start = end
        end += timedelta(seconds=10)
        self.assertEqual(self.put(self.payload(start, [(start, end)], end, 10_000, status="ended")).status_code, 200)
        history = self.history(limit=2)
        self.assertEqual(history["today_focus_ms"], 250_000)
        self.assertEqual(history["today_completed_focus"], 4)
        self.assertEqual(history["focus_since_long_break"], 0)
        self.assertEqual([row["status"] for row in history["sessions"]], ["ended", "completed"])
        self.assertTrue(history["has_more"])
        self.assertEqual(len(self.history(limit=2, offset=5)["sessions"]), 1)

    def test_rejects_wrong_duration_invalid_mode_mismatched_id_and_intervals(self):
        start = self.midnight
        end = start + timedelta(minutes=1)
        payload = self.payload(start, [(start, end)], end, 60_000)
        for change in (
            {"actual_focused_ms": 58_000}, {"planned_minutes": 2}, {"mode": "invalid"},
            {"mode": "short_break", "actual_focused_ms": 0, "task_id": str(uuid4())},
            {"start_time": 123}, {"start_time": "2026-01-01T00:00:00"},
            {"active_intervals": payload["active_intervals"] * 2},
        ):
            with self.subTest(change=change):
                self.assertEqual(self.put(payload | change).status_code, 422)
        self.assertEqual(self.client.put(f"/focus/sessions/{uuid4()}", json=payload).status_code, 422)
        self.assertEqual(self.client.get("/focus/history?limit=101").status_code, 422)
        self.assertEqual(self.history()["sessions"], [])

    def test_stopwatch_counts_unpaused_time_without_planned_duration_or_pomodoro_credit(self):
        start = self.midnight
        pause = start + timedelta(hours=2)
        resume = pause + timedelta(hours=1)
        end = resume + timedelta(hours=3)
        task_id = str(uuid4())
        stopwatch = self.payload(
            start, [(start, pause), (resume, end)], end, 5 * 3_600_000,
            mode="stopwatch", planned_minutes=None, task_id=task_id,
        )
        self.assertEqual(self.put(stopwatch | {"planned_minutes": 240}).status_code, 422)
        self.assertEqual(self.put(stopwatch | {"actual_focused_ms": 6 * 3_600_000}).status_code, 422)
        saved = self.put(stopwatch)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(self.put(stopwatch).json(), saved.json())
        history = self.history()
        self.assertEqual(history["today_focus_ms"], 5 * 3_600_000)
        self.assertEqual(history["task_focus_ms"], {task_id: 5 * 3_600_000})
        self.assertEqual(history["today_completed_focus"], 1)
        self.assertEqual(history["focus_since_long_break"], 0)

    def test_migrates_legacy_focus_table_without_losing_sessions(self):
        legacy_db = self.db_path.with_name("legacy.sqlite3")
        start = self.midnight
        end = start + timedelta(minutes=1)
        payload = self.payload(start, [(start, end)], end, 60_000)
        with closing(sqlite3.connect(legacy_db)) as connection, connection:
            connection.execute("""
                CREATE TABLE focus_sessions (
                    session_id TEXT PRIMARY KEY NOT NULL,
                    task_id TEXT, task_title TEXT,
                    start_time TEXT NOT NULL, end_time TEXT NOT NULL,
                    planned_minutes INTEGER NOT NULL CHECK (planned_minutes BETWEEN 1 AND 240),
                    actual_focused_ms INTEGER NOT NULL,
                    mode TEXT NOT NULL CHECK (mode IN ('focus', 'short_break', 'long_break')),
                    status TEXT NOT NULL, active_intervals TEXT NOT NULL
                )
            """)
            connection.execute("CREATE INDEX focus_by_end ON focus_sessions (end_time, session_id)")
            connection.execute("""
                INSERT INTO focus_sessions VALUES (?, NULL, NULL, ?, ?, 1, 60000, 'focus', 'completed', ?)
            """, (payload["session_id"], utc_text(start), utc_text(end), json.dumps(payload["active_intervals"])))
        for _ in range(2):
            with TestClient(create_app(self.db_path, task_db_path=legacy_db)) as client:
                rows = client.get("/focus/history").json()["sessions"]
                self.assertEqual([row["session_id"] for row in rows], [payload["session_id"]])
                self.assertEqual(client.put(f"/focus/sessions/{payload['session_id']}", json=payload).status_code, 200)
