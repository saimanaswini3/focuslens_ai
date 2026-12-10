from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from io import StringIO
import unittest
from unittest.mock import patch

from tracker import main


BASE_TIME = datetime(2026, 1, 1, tzinfo=timezone.utc)


def sample(tick, wall_seconds=None):
    if wall_seconds is None:
        wall_seconds = tick
    return main.SampleTime(tick, BASE_TIME + timedelta(seconds=wall_seconds))


class UsageTrackerTests(unittest.TestCase):
    def setUp(self):
        self.tracker = main.UsageTracker()
        self.output = StringIO()
        redirect = redirect_stdout(self.output)
        redirect.__enter__()
        self.addCleanup(redirect.__exit__, None, None, None)

    def test_unavailable_processes_are_skipped(self):
        with (
            patch.object(main.win32gui, "GetForegroundWindow", return_value=10),
            patch.object(main.win32process, "GetWindowThreadProcessId", return_value=(1, 42)),
            patch.object(main.psutil, "Process", side_effect=[
                main.psutil.NoSuchProcess(42), main.psutil.AccessDenied(42)
            ]),
        ):
            self.assertIsNone(main.get_active_app())
            self.assertIsNone(main.get_active_app())

    def test_duration_uses_monotonic_time_when_wall_clock_changes(self):
        self.tracker.update("editor.exe", sample(10, 100))
        self.tracker.update("calendar.exe", sample(12.5, 40))
        self.assertEqual(self.tracker.totals["editor.exe"], 2.5)
        self.assertIn("00:01:40.000+00:00 -> 2026-01-01T00:00:40.000+00:00 | 2.50 s", self.output.getvalue())

    def test_repeated_application_sessions_add_to_total(self):
        self.tracker.update("editor.exe", sample(0))
        self.tracker.update("editor.exe", sample(1))
        self.tracker.update("calendar.exe", sample(2))
        self.tracker.update("editor.exe", sample(4))
        self.tracker.finish_session(sample(7))
        self.assertEqual(self.tracker.totals, {"editor.exe": 5, "calendar.exe": 2})
        self.assertEqual(self.output.getvalue().count("editor.exe |"), 2)

    def test_idle_time_is_excluded_and_usage_resumes(self):
        with (
            patch.object(main, "desktop_is_active", return_value=True),
            patch.object(main, "get_idle_seconds", side_effect=[0, 5.75, 9, 0]),
            patch.object(main.SampleTime, "now", side_effect=[sample(t) for t in (0, 5.75, 9, 10)]),
            patch.object(main, "get_active_app", return_value="editor.exe"),
        ):
            for _ in range(4):
                main.sample_usage(self.tracker, idle_threshold=5)
        self.tracker.finish_session(sample(12))
        self.assertEqual(self.tracker.totals["editor.exe"], 7)

    def test_total_sums_unrounded_sessions_before_formatting(self):
        self.tracker.update("editor.exe", sample(0))
        self.tracker.update("calendar.exe", sample(1800.244))
        self.tracker.update("editor.exe", sample(3600.488))
        self.tracker.finish_session(sample(3600.496))
        self.tracker.print_summary()
        self.assertEqual(
            self.output.getvalue().splitlines()[-1],
            "Total active usage | 3600.50 s (01:00:00)",
        )

    def test_lock_screen_apps_pause_usage_on_normal_desktop(self):
        with (
            patch.object(main, "desktop_is_active", return_value=True),
            patch.object(main, "get_idle_seconds", return_value=0),
            patch.object(main.SampleTime, "now", side_effect=[sample(t) for t in (0, 2, 15, 17)]),
            patch.object(main, "get_active_app", side_effect=[
                "editor.exe", "editor.exe", "LOCKAPP.EXE", "CredentialUIBroker.exe",
                "editor.exe", "editor.exe",
            ]),
        ):
            for _ in range(5):
                main.sample_usage(self.tracker, idle_threshold=60)
            main.sample_usage(self.tracker, idle_threshold=60, stopping=True)
        self.tracker.print_summary()
        self.assertEqual(self.tracker.totals, {"editor.exe": 4})
        self.assertNotIn("lockapp.exe", self.output.getvalue().lower())
        self.assertNotIn("credentialuibroker.exe", self.output.getvalue().lower())

    def test_desktop_switch_during_foreground_lookup_discards_sample(self):
        self.tracker.update("editor.exe", sample(0))
        self.tracker.update("editor.exe", sample(2))
        with (
            patch.object(main, "desktop_is_active", side_effect=[True, False]),
            patch.object(main, "get_idle_seconds", return_value=0),
            patch.object(main, "get_active_app", return_value="calendar.exe"),
        ):
            main.sample_usage(self.tracker, idle_threshold=60)
        self.assertIsNone(self.tracker.session)
        self.assertEqual(self.tracker.totals, {"editor.exe": 2})

    def test_unavailable_desktop_ends_session_at_last_active_sample(self):
        self.tracker.update("editor.exe", sample(0))
        self.tracker.update("editor.exe", sample(3))
        with (
            patch.object(main, "desktop_is_active", return_value=False),
            patch.object(main.SampleTime, "now", return_value=sample(4)),
            patch.object(main, "get_active_app") as get_app,
        ):
            main.sample_usage(self.tracker, idle_threshold=60)
        get_app.assert_not_called()
        self.assertIsNone(self.tracker.session)
        self.assertEqual(self.tracker.totals["editor.exe"], 3)

    def test_ctrl_c_finalizes_and_prints_summary_in_duration_order(self):
        with (
            patch.object(main, "desktop_is_active", return_value=True),
            patch.object(main, "get_idle_seconds", return_value=0),
            patch.object(main.SampleTime, "now", side_effect=[sample(t) for t in (0, 1, 4)]),
            patch.object(main, "get_active_app", side_effect=["editor.exe", "calendar.exe", "calendar.exe"]),
            patch.object(main.time, "sleep", side_effect=[None, KeyboardInterrupt]),
        ):
            main.main()
        summary = self.output.getvalue().split("Usage summary\n")[1]
        self.assertEqual(summary.splitlines(), [
            "calendar.exe | 3.00 s", "editor.exe | 1.00 s",
            "Total active usage | 4.00 s (00:00:04)",
        ])


if __name__ == "__main__":
    unittest.main()
