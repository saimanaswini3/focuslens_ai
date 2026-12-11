import sqlite3
from contextlib import ExitStack, closing
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from .main import create_app


class TaskTests(TestCase):
    def setUp(self):
        resources = ExitStack()
        self.addCleanup(resources.close)
        directory = resources.enter_context(TemporaryDirectory())
        self.db_path = Path(directory) / "test.sqlite3"
        self.client = resources.enter_context(TestClient(create_app(self.db_path)))
        self.payload = {
            "title": "  Read SQLite's guide  ",
            "description": "Notes; SELECT * FROM tasks;",
            "category": "Study",
            "priority": "High",
            "due_date": "2026-12-11",
        }

    def create_task(self, **fields):
        response = self.client.post("/tasks", json=self.payload | fields)
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def test_create_read_edit_delete_and_persist(self):
        self.assertEqual(self.client.get("/tasks").json(), [])
        with closing(sqlite3.connect(self.db_path)) as connection:
            self.assertIsNone(connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tasks'"
            ).fetchone())
        task = self.create_task()
        other = self.create_task(title="Other", due_date="2026-12-10")
        task_url = f"/tasks/{task['task_id']}"
        self.assertNotEqual(other["task_id"], task["task_id"])
        self.assertEqual(task["title"], "Read SQLite's guide")
        self.assertEqual(task["description"], self.payload["description"])
        self.assertEqual(task["status"], "Pending")
        self.assertEqual(task["created_at"], task["updated_at"])
        self.assertIsNone(task["completed_at"])
        self.assertEqual(self.client.get(task_url).json(), task)
        self.assertEqual(self.client.get("/tasks").json(), [other, task])
        update = self.client.patch(task_url, json={
            "description": None, "priority": "Low", "category": "Work", "due_date": "2026-12-12",
        })
        self.assertEqual(update.status_code, 200, update.text)
        edited = update.json()
        self.assertEqual(edited["title"], task["title"])
        self.assertIsNone(edited["description"])
        self.assertEqual(edited["priority"], "Low")
        self.assertEqual(edited["category"], "Work")
        self.assertEqual(edited["due_date"], "2026-12-12")
        self.assertEqual(edited["created_at"], task["created_at"])
        self.assertGreaterEqual(
            datetime.fromisoformat(edited["updated_at"].replace("Z", "+00:00")),
            datetime.fromisoformat(task["updated_at"].replace("Z", "+00:00")),
        )
        with TestClient(create_app(self.db_path)) as reopened:
            self.assertEqual(reopened.get(task_url).json(), edited)
            self.assertEqual(reopened.delete(task_url).status_code, 204)
        self.assertEqual(self.client.get(task_url).status_code, 404)
        self.assertEqual(self.client.get("/tasks").json(), [other])

    def test_completion_timestamps_follow_status_transitions(self):
        task = self.create_task(status="In Progress")
        url = f"/tasks/{task['task_id']}"
        self.assertIsNone(task["completed_at"])
        with patch("api.tasks.datetime", wraps=datetime) as clock:
            clock.now.return_value = datetime(2090, 1, 1, tzinfo=timezone.utc)
            completed = self.client.patch(url, json={"status": "Completed"}).json()
            self.assertEqual(completed["completed_at"], "2090-01-01T00:00:00Z")
            clock.now.return_value = datetime(2090, 1, 2, tzinfo=timezone.utc)
            edited = self.client.patch(url, json={"title": "Edited"}).json()
            self.assertEqual(edited["completed_at"], completed["completed_at"])
            self.assertEqual(edited["updated_at"], "2090-01-02T00:00:00Z")
            reopened = self.client.patch(url, json={"status": "Pending"}).json()
            self.assertIsNone(reopened["completed_at"])
            completed_again = self.client.patch(url, json={"status": "Completed"}).json()
            self.assertEqual(completed_again["completed_at"], reopened["updated_at"])
        created_complete = self.create_task(status="Completed")
        self.assertEqual(created_complete["completed_at"], created_complete["created_at"])

    def test_invalid_task_inputs_and_unknown_ids(self):
        task = self.create_task()
        url = f"/tasks/{task['task_id']}"
        for fields in (
            {"title": "  "}, {"title": "x" * 201}, {"title": "\x00title"}, {"description": "x" * 5001},
            {"category": "invalid"}, {"priority": "urgent"}, {"status": "Done"},
            {"due_date": "2026-02-30"}, {"due_date": "20261211"}, {"due_date": 1796947200},
            {"title": None}, {"due_date": None}, {"category": None}, {"priority": None},
            {"status": None}, {"completed_at": "2026-12-11T00:00:00Z"},
        ):
            with self.subTest(fields=list(fields)):
                self.assertEqual(self.client.post("/tasks", json=self.payload | fields).status_code, 422)
                self.assertEqual(self.client.patch(url, json=fields).status_code, 422)
        self.assertEqual(self.client.post("/tasks", json={}).status_code, 422)
        self.assertEqual(self.client.patch(url, json={}).status_code, 422)
        self.assertEqual(self.client.get(url).json(), task)
        self.assertEqual(self.client.get("/tasks/invalid").status_code, 422)
        missing = f"/tasks/{uuid4()}"
        self.assertEqual(self.client.get(missing).status_code, 404)
        self.assertEqual(self.client.patch(missing, json={"title": "Missing"}).status_code, 404)
        self.assertEqual(self.client.delete(missing).status_code, 404)
