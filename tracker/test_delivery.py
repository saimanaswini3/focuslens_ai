from contextlib import ExitStack, closing, redirect_stdout
from datetime import datetime, timedelta, timezone
import http.client
from io import StringIO
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time
from unittest import TestCase
from unittest.mock import patch
from uuid import UUID

import uvicorn

from api.main import create_app
from tracker import delivery, main


class TrackerDeliveryTests(TestCase):
    def setUp(self):
        self.resources = ExitStack()
        self.addCleanup(self.resources.close)
        directory = Path(self.resources.enter_context(TemporaryDirectory()))
        self.queue_path = directory / "pending.sqlite3"
        self.api_path = directory / "api.sqlite3"
        self.output = self.resources.enter_context(redirect_stdout(StringIO()))
        self.base = datetime(2026, 1, 15, tzinfo=timezone.utc)

    def pending(self):
        with closing(sqlite3.connect(self.queue_path)) as db:
            return [json.loads(row[0]) for row in db.execute(
                "SELECT payload FROM pending ORDER BY rowid"
            )]

    def wait_for(self, condition):
        deadline = time.monotonic() + 5
        while not condition():
            if time.monotonic() >= deadline:
                self.fail("Timed out waiting for the delivery worker or API")
            Event().wait(0.02)

    def start_api(self):
        server = uvicorn.Server(uvicorn.Config(
            create_app(self.api_path), host="127.0.0.1", port=0,
            log_level="error", access_log=False,
        ))
        worker = Thread(target=server.run, daemon=True)
        worker.start()

        def stop_api():
            server.should_exit = True
            worker.join(5)
            self.assertFalse(worker.is_alive())

        self.resources.callback(stop_api)
        self.wait_for(lambda: server.started)
        port = server.servers[0].sockets[0].getsockname()[1]
        self.resources.enter_context(patch.object(delivery, "BACKEND_PORT", port))
        return port

    def request(self, port, method, path, payload=None):
        with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=2)) as client:
            client.request(method, path, json.dumps(payload) if payload else None,
                           {"Content-Type": "application/json"})
            with client.getresponse() as response:
                return response.status, json.load(response)

    def test_offline_ctrl_c_persists_then_replays_to_real_api(self):
        samples = [
            main.SampleTime(0, self.base),
            main.SampleTime(2, self.base - timedelta(seconds=30)),
            main.SampleTime(5, self.base - timedelta(seconds=27)),
        ]
        with (
            patch.object(delivery, "post_session", side_effect=ConnectionRefusedError),
            patch.object(main, "pending_database", return_value=self.queue_path),
            patch.object(main, "desktop_is_active", return_value=True),
            patch.object(main, "get_idle_seconds", return_value=0),
            patch.object(main.SampleTime, "now", side_effect=samples),
            patch.object(main, "get_active_app", side_effect=[
                "editor.exe", "browser.exe", "browser.exe",
            ]),
            patch.object(main.time, "sleep", side_effect=[None, KeyboardInterrupt]),
        ):
            main.main(share_usage=True)

        first, final = self.pending()
        self.assertEqual([entry["app_name"] for entry in (first, final)],
                         ["editor.exe", "browser.exe"])
        self.assertNotEqual(first["session_id"], final["session_id"])
        for entry, duration in ((first, 2), (final, 3)):
            self.assertEqual(UUID(entry["session_id"]).version, 4)
            self.assertEqual(entry["duration_seconds"], duration)
            elapsed = datetime.fromisoformat(entry["end_time"]) - datetime.fromisoformat(
                entry["start_time"]
            )
            self.assertEqual(elapsed.total_seconds(), duration)
        self.assertIn("Total active usage | 5.00 s", self.output.getvalue())

        port = self.start_api()
        # Simulate a prior successful insert whose acknowledgement never reached the tracker.
        self.assertEqual(self.request(port, "POST", "/sessions", first)[0], 201)
        sender = delivery.SessionDelivery(self.queue_path)
        self.resources.callback(sender.close)
        self.wait_for(lambda: not self.pending())
        status, records = self.request(port, "GET", "/sessions")
        self.assertEqual(status, 200)
        self.assertCountEqual([row["session_id"] for row in records],
                              [first["session_id"], final["session_id"]])

    def test_slow_request_does_not_block_enqueue_and_conflict_is_retained(self):
        port = self.start_api()
        sending = Event()
        release = Event()
        real_post = delivery.post_session

        def blocked_post(payload):
            sending.set()
            if not release.wait(5):
                raise TimeoutError()
            return real_post(payload)

        self.resources.enter_context(patch.object(delivery, "post_session", blocked_post))
        sender = delivery.SessionDelivery(self.queue_path)
        self.resources.callback(sender.close)
        self.resources.callback(release.set)
        sender.enqueue("editor.exe", self.base, 5)
        self.assertTrue(sending.wait(2))
        first = self.pending()[0]
        self.assertEqual(self.request(port, "POST", "/sessions",
                                      dict(first, app_name="different.exe"))[0], 201)
        sender.enqueue("browser.exe", self.base + timedelta(seconds=5), 3)
        self.assertEqual(len(self.pending()), 2)
        release.set()
        self.wait_for(lambda: self.pending() == [first])
        _, records = self.request(port, "GET", "/sessions")
        self.assertCountEqual([row["app_name"] for row in records],
                              ["different.exe", "browser.exe"])

    def test_worker_retries_without_new_sessions_when_api_recovers(self):
        offline_attempt = Event()
        api_available = Event()
        real_post = delivery.post_session

        def recovering_post(payload):
            if not api_available.is_set():
                offline_attempt.set()
                raise ConnectionRefusedError()
            return real_post(payload)

        self.resources.enter_context(patch.object(delivery, "post_session", recovering_post))
        self.resources.enter_context(patch.object(delivery, "RETRY_SECONDS", 0.05))
        sender = delivery.SessionDelivery(self.queue_path)
        self.resources.callback(sender.close)
        sender.enqueue("editor.exe", self.base, 5)
        self.assertTrue(offline_attempt.wait(2))
        [saved] = self.pending()
        port = self.start_api()
        api_available.set()
        self.wait_for(lambda: not self.pending())
        _, records = self.request(port, "GET", "/sessions")
        self.assertEqual([row["session_id"] for row in records], [saved["session_id"]])

    def test_default_tracking_does_not_open_queue(self):
        with (
            patch.object(main, "pending_database") as queue_path,
            patch.object(main, "sample_usage", side_effect=[KeyboardInterrupt, None]),
        ):
            main.main()
        queue_path.assert_not_called()
        self.assertFalse(self.queue_path.exists())
