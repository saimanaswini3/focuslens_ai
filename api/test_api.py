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

    def test_history_splits_midnight_and_counts_overlap_once(self):
        day = datetime(2026, 1, 14).date()
        midnight = datetime.combine(day, time.min).astimezone(timezone.utc)
        for session_id, app, start, end in (
            ("first", "editor.exe", -30, 20),
            ("second", "browser.exe", 10, 40),
            ("nested", "other.exe", 15, 16),
        ):
            response = self.client.post("/sessions", json={
                "session_id": session_id,
                "app_name": app,
                "start_time": (midnight + timedelta(seconds=start)).isoformat(),
                "end_time": (midnight + timedelta(seconds=end)).isoformat(),
                "duration_seconds": end - start,
            })
            self.assertEqual(response.status_code, 201, response.text)

        response = self.client.get("/analytics/range", params={
            "start_date": "2026-01-13", "end_date": "2026-01-15",
        })
        self.assertEqual(response.status_code, 200, response.text)
        summary = response.json()
        self.assertEqual(summary["total_active_seconds"], 70)
        self.assertAlmostEqual(summary["daily_average_seconds"], 70 / 3)
        self.assertEqual(summary["most_used_application"], {
            "app_name": "editor.exe", "duration_seconds": 50,
        })
        self.assertEqual([(row["date"], row["total_active_seconds"]) for row in summary["daily_usage"]], [
            ("2026-01-13", 30), ("2026-01-14", 40), ("2026-01-15", 0),
        ])
        daily = self.client.get("/analytics/daily", params={"date": day.isoformat()}).json()
        self.assertEqual(daily["daily_usage"], summary["daily_usage"][1:2])
        self.assertEqual(daily["daily_average_seconds"], 40)
        self.assertEqual(summary["daily_usage"][2]["applications"], [])

    def test_history_uses_independent_midnights_at_offset_changes(self):
        start = datetime(2026, 3, 8, 5, tzinfo=timezone.utc)
        end = datetime(2026, 3, 9, 4, tzinfo=timezone.utc)
        response = self.client.post("/sessions", json=dict(
            self.session, start_time=start.isoformat(), end_time=end.isoformat(),
            duration_seconds=23 * 3600,
        ))
        self.assertEqual(response.status_code, 201, response.text)
        with patch("api.analytics.local_midnight", side_effect=[start, end]) as midnight:
            response = self.client.get("/analytics/daily?date=2026-03-08")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(midnight.call_count, 2)
        self.assertEqual(response.json()["total_active_seconds"], 23 * 3600)

    def test_history_empty_and_invalid_dates(self):
        result = self.client.get("/analytics/daily?date=2026-01-14").json()
        self.assertEqual(result["total_active_seconds"], 0)
        self.assertEqual(result["daily_average_seconds"], 0)
        self.assertIsNone(result["most_used_application"])
        self.assertEqual(result["daily_usage"], [{
            "date": "2026-01-14", "total_active_seconds": 0, "applications": [],
        }])
        for path in (
            "/analytics/daily", "/analytics/daily?date=20260114",
            "/analytics/daily?date=2026-02-30", "/analytics/daily?date=9999-12-31",
            "/analytics/range?start_date=2026-01-15&end_date=2026-01-14",
            "/analytics/range?start_date=2025-01-01&end_date=2026-01-03",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 422)

    def test_app_usage_matches_analytics_and_counts_each_record_once(self):
        day = datetime(2026, 1, 14).date()
        midnight = datetime.combine(day, time.min).astimezone(timezone.utc)
        unusual_app = "app & #?.exe"
        for session_id, app, start, end in (
            ("boundary", unusual_app, -30, 20),
            ("overlap", "second.exe", 10, 40),
            ("covered", "covered.exe", 12, 18),
            ("outside", unusual_app, -120, -90),
        ):
            response = self.client.post("/sessions", json={
                "session_id": session_id,
                "app_name": app,
                "start_time": (midnight + timedelta(seconds=start)).isoformat(),
                "end_time": (midnight + timedelta(seconds=end)).isoformat(),
                "duration_seconds": end - start,
            })
            self.assertEqual(response.status_code, 201, response.text)

        params = {"start_date": "2026-01-14", "end_date": "2026-01-15"}
        summary = self.client.get("/analytics/apps", params=params)
        self.assertEqual(summary.status_code, 200, summary.text)
        self.assertEqual(summary.json()["total_active_seconds"], 40)
        apps = {app["app_name"]: app for app in summary.json()["applications"]}
        self.assertEqual({name: (app["duration_seconds"], app["session_count"])
                          for name, app in apps.items()}, {
            unusual_app: (20, 1), "second.exe": (20, 1), "covered.exe": (0, 1),
        })
        analytics = self.client.get("/analytics/range", params=params).json()
        self.assertEqual(analytics["total_active_seconds"], summary.json()["total_active_seconds"])
        for app in analytics["applications"]:
            self.assertEqual(apps[app["app_name"]]["duration_seconds"], app["duration_seconds"])

        for name, expected in ((unusual_app, 20), ("second.exe", 20), ("covered.exe", 0)):
            detail = self.client.get("/analytics/app", params=params | {"app_name": name})
            self.assertEqual(detail.status_code, 200, detail.text)
            body = detail.json()
            self.assertEqual(body["daily_usage"], [
                {"date": "2026-01-14", "duration_seconds": expected},
                {"date": "2026-01-15", "duration_seconds": 0},
            ])
            self.assertEqual(len(body["recent_sessions"]), 1)
            session = body["recent_sessions"][0]
            self.assertEqual(session["active_seconds"], expected)
            if name == unusual_app:
                self.assertEqual(datetime.fromisoformat(session["start_time"].replace("Z", "+00:00")), midnight)

        across_midnight = self.client.get("/analytics/apps", params=params | {
            "start_date": "2026-01-13",
        }).json()
        split_app = next(app for app in across_midnight["applications"] if app["app_name"] == unusual_app)
        self.assertEqual(split_app["session_count"], 2)
        self.assertEqual(split_app["duration_seconds"], 80)

    def test_app_usage_returns_most_recent_sessions_and_validates_dates(self):
        day = datetime(2026, 1, 14).date()
        midnight = datetime.combine(day, time.min).astimezone(timezone.utc)
        for index in range(21):
            start = midnight + timedelta(minutes=index)
            response = self.client.post("/sessions", json=dict(
                self.session, session_id=str(index), start_time=start.isoformat(),
                end_time=(start + timedelta(seconds=30)).isoformat(),
            ))
            self.assertEqual(response.status_code, 201, response.text)
        params = {"start_date": day.isoformat(), "end_date": day.isoformat()}
        detail_params = params | {"app_name": self.session["app_name"]}
        detail = self.client.get("/analytics/app", params=detail_params)
        self.assertEqual(detail.status_code, 200, detail.text)
        self.assertEqual([s["session_id"] for s in detail.json()["recent_sessions"]],
                         [str(i) for i in range(20, 0, -1)])
        self.assertEqual(self.client.get("/analytics/apps", params=params).json()["applications"][0]["session_count"], 21)
        self.assertEqual(self.client.get("/analytics/app", params=detail_params | {
            "app_name": "missing.exe",
        }).json()["recent_sessions"], [])
        self.assertEqual(self.client.get("/analytics/apps", params={
            "start_date": "2026-01-15", "end_date": "2026-01-15",
        }).json(), {"total_active_seconds": 0, "applications": []})
        self.assertEqual(self.client.get("/analytics/app", params=params).status_code, 422)
        for path, query in (("/analytics/apps", params), ("/analytics/app", detail_params)):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path, params=query | {"start_date": "2026-02-30"}).status_code, 422)
                self.assertEqual(self.client.get(path, params=query | {"end_date": "2026-01-13"}).status_code, 422)
