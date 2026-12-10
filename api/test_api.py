from contextlib import ExitStack
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient

from .main import create_app
from .remove_sample_session import remove_sample


class ApiTests(TestCase):
    def setUp(self):
        resources = ExitStack()
        self.addCleanup(resources.close)
        directory = resources.enter_context(TemporaryDirectory())
        self.db_path = Path(directory) / "test.sqlite3"
        self.client = resources.enter_context(TestClient(create_app(self.db_path)))
        self.session = {
            "session_id": "example-1",
            "app_name": "example.exe",
            "start_time": "2026-01-14T10:00:00+05:30",
            "end_time": "2026-01-14T10:00:30+05:30",
            "duration_seconds": 30,
        }

    def test_health_and_empty_database(self):
        self.assertEqual(self.client.get("/health").json(), {"status": "ok"})
        self.assertEqual(self.client.get("/sessions").json(), [])
        analytics = self.client.get("/analytics/today").json()
        self.assertEqual(analytics["total_active_seconds"], 0)
        self.assertEqual(analytics["applications"], [])

    def test_create_list_and_persist(self):
        # Quotes and SQL words should be stored as ordinary text.
        session = dict(self.session, app_name="app'; DROP TABLE example; --")
        response = self.client.post("/sessions", json=session)
        self.assertEqual(response.status_code, 201, response.text)
        record = response.json()
        self.assertEqual(record["app_name"], session["app_name"])
        self.assertEqual(record["start_time"], "2026-01-14T04:30:00Z")
        created_at = datetime.fromisoformat(record["created_at"].replace("Z", "+00:00"))
        self.assertEqual(created_at.utcoffset(), timedelta(0))
        with TestClient(create_app(self.db_path)) as reopened:
            self.assertEqual(reopened.get("/sessions").json(), [record])

    def test_duplicate_does_not_replace_original(self):
        original = self.client.post("/sessions", json=self.session)
        self.assertEqual(original.status_code, 201)
        duplicate = self.client.post("/sessions", json=dict(self.session, app_name="other.exe"))
        self.assertEqual(duplicate.status_code, 409)
        self.assertEqual(self.client.get("/sessions").json(), [original.json()])

    def test_cleanup_removes_only_the_exact_sample_id(self):
        for session_id in ("test-001", "test-001-copy", "actual-usage"):
            response = self.client.post("/sessions", json=dict(self.session, session_id=session_id))
            self.assertEqual(response.status_code, 201, response.text)
        self.assertTrue(remove_sample(self.db_path))
        self.assertFalse(remove_sample(self.db_path))
        records = self.client.get("/sessions").json()
        self.assertEqual([row["session_id"] for row in records], ["actual-usage", "test-001-copy"])

    def test_invalid_data_is_rejected(self):
        invalid_values = [
            {"session_id": "  "},
            {"app_name": 123},
            {"start_time": "2026-01-14T10:00:00"},
            {"start_time": 1768384800},
            {"end_time": self.session["start_time"]},
            {"duration_seconds": -1},
            {"duration_seconds": True},
            {"duration_seconds": "NaN"},
            {"duration_seconds": 29},
            {"created_at": "2026-01-14T10:00:00Z"},
        ]
        for fields in invalid_values:
            with self.subTest(fields=fields):
                response = self.client.post("/sessions", json=self.session | fields)
                self.assertEqual(response.status_code, 422, response.text)
        missing_field = self.session.copy()
        del missing_field["app_name"]
        self.assertEqual(self.client.post("/sessions", json=missing_field).status_code, 422)
        response = self.client.post(
            "/sessions",
            content='{"duration_seconds": 1e309}',
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(self.client.get("/sessions").json(), [])

    def test_today_clips_both_midnights_and_sorts_aggregates(self):
        local_now = datetime(2026, 1, 14, 12)
        today = local_now.date()
        start = datetime.combine(today, time.min).astimezone(timezone.utc)
        end = datetime.combine(today + timedelta(days=1), time.min).astimezone(timezone.utc)
        second = timedelta(seconds=1)
        examples = [
            ("browser.exe", start - 20 * second, start + 10 * second),
            ("browser.exe", start + 30 * second, start + 50 * second),
            ("browser.exe", start + 35 * second, start + 45 * second),
            ("terminal.exe", start + 40 * second, start + 55 * second),
            ("editor.exe", end - 40 * second, end + 90 * second),
            ("yesterday.exe", start - second, start),
            ("tomorrow.exe", end, end + second),
        ]
        for index, (app, begins, finishes) in enumerate(examples):
            response = self.client.post("/sessions", json={
                "session_id": str(index),
                "app_name": app,
                "start_time": begins.isoformat(),
                "end_time": finishes.isoformat(),
                "duration_seconds": (finishes - begins).total_seconds(),
            })
            self.assertEqual(response.status_code, 201, response.text)
        with patch("api.main.datetime") as clock:
            clock.now.return_value = local_now
            response = self.client.get("/analytics/today")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {
            "date": "2026-01-14",
            "total_active_seconds": 75,
            "applications": [
                {"app_name": "editor.exe", "duration_seconds": 40},
                {"app_name": "browser.exe", "duration_seconds": 30},
                {"app_name": "terminal.exe", "duration_seconds": 5},
            ],
        })
