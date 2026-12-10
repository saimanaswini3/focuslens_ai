import argparse
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta
import math
import sqlite3
import sys
import time

import psutil
import pywintypes
import win32api
import win32gui
import win32process
import win32service

if __package__:
    from .delivery import SessionDelivery, pending_database
else:
    from delivery import SessionDelivery, pending_database


DEFAULT_IDLE_SECONDS = 60
DESKTOP_READOBJECTS = 0x0001
UOI_NAME = 2
LOCK_SCREEN_APPS = {"lockapp.exe", "credentialuibroker.exe"}


def get_active_app() -> str | None:
    """Return the executable name for the current foreground window."""
    try:
        window = win32gui.GetForegroundWindow()
        if not window:
            return None
        _, process_id = win32process.GetWindowThreadProcessId(window)
        if not process_id:
            return None
        return psutil.Process(process_id).name()
    except (pywintypes.error, psutil.NoSuchProcess, psutil.AccessDenied):
        # The window can close or its process can become unavailable mid-check.
        return None


def desktop_is_active() -> bool:
    """Check whether input is going to the normal interactive desktop."""
    try:
        desktop = win32service.OpenInputDesktop(0, False, DESKTOP_READOBJECTS)
        try:
            name = win32service.GetUserObjectInformation(desktop, UOI_NAME)
            return name.casefold() == "default"
        finally:
            desktop.CloseDesktop()
    except pywintypes.error:
        # Windows can deny access when the secure desktop is active.
        return False


def get_idle_seconds() -> float:
    """Read how long it has been since Windows last recorded input."""
    last_input = win32api.GetLastInputInfo()
    # Windows reports 32-bit millisecond ticks that periodically wrap to zero.
    elapsed_ms = (win32api.GetTickCount() - last_input) & 0xFFFFFFFF
    return elapsed_ms / 1000


@dataclass(frozen=True)
class SampleTime:
    tick: float
    local: datetime

    @classmethod
    def now(cls) -> "SampleTime":
        return cls(time.monotonic(), datetime.now().astimezone())


@dataclass(frozen=True)
class Session:
    app: str
    start: SampleTime


class UsageTracker:
    def __init__(self, delivery: SessionDelivery | None = None) -> None:
        self.delivery = delivery
        self.session: Session | None = None
        self.last_active_sample: SampleTime | None = None
        self.totals: dict[str, float] = defaultdict(float)

    def update(self, app: str | None, sample: SampleTime) -> None:
        if self.session and self.session.app != app:
            self.finish_session(sample)
        if app is not None:
            if self.session is None:
                self.session = Session(app, sample)
            self.last_active_sample = sample

    def finish_session(self, end: SampleTime) -> None:
        session = self.session
        if session is None:
            return
        if end.tick < session.start.tick:
            end = session.start
        duration = end.tick - session.start.tick
        self.totals[session.app] += duration
        self.session = None
        self.last_active_sample = None
        print(
            f"{session.app} | {session.start.local.isoformat(timespec='milliseconds')} "
            f"-> {end.local.isoformat(timespec='milliseconds')} | {duration:.2f} s",
            flush=True,
        )
        if self.delivery is not None:
            try:
                self.delivery.enqueue(session.app, session.start.local, duration)
            except (OSError, sqlite3.Error):
                print("Could not write the session to the local queue. It is included "
                      "in the terminal summary.", file=sys.stderr, flush=True)

    def print_summary(self) -> None:
        print("\nUsage summary")
        if not self.totals:
            print("No application usage recorded.")
        for app in sorted(self.totals, key=self.totals.get, reverse=True):
            print(f"{app} | {self.totals[app]:.2f} s")
        total = math.fsum(self.totals.values())
        hours, remainder = divmod(round(total), 3600)
        minutes, seconds = divmod(remainder, 60)
        print(f"Total active usage | {total:.2f} s ({hours:02d}:{minutes:02d}:{seconds:02d})")


def sample_usage(
    tracker: UsageTracker, idle_threshold: float, *, stopping: bool = False
) -> None:
    """Record usage only when the desktop and foreground app can be verified."""
    try:
        app = get_active_app() if desktop_is_active() else None
        # Lock and sign-in windows can appear even on the normal input desktop.
        is_usage_app = app is not None and app.casefold() not in LOCK_SCREEN_APPS
        idle_seconds = get_idle_seconds() if is_usage_app else None
    except pywintypes.error:
        idle_seconds = None

    # Recheck the desktop in case Windows switched during the foreground lookup.
    if idle_seconds is None or not desktop_is_active():
        if tracker.last_active_sample is not None:
            tracker.finish_session(tracker.last_active_sample)
        return

    sample = SampleTime.now()
    if idle_seconds >= idle_threshold:
        # Subtract any time past the threshold, including the polling delay.
        past_threshold = idle_seconds - idle_threshold
        cutoff = SampleTime(
            sample.tick - past_threshold,
            sample.local - timedelta(seconds=past_threshold),
        )
        tracker.finish_session(cutoff)
    elif stopping:
        tracker.finish_session(sample)
    else:
        tracker.update(app, sample)


def main(idle_threshold: float = DEFAULT_IDLE_SECONDS, *, share_usage: bool = False) -> None:
    delivery = None
    if share_usage:
        try:
            delivery = SessionDelivery(pending_database())
        except (OSError, sqlite3.Error):
            print("Could not open the local session queue. Tracking in the terminal only.",
                  file=sys.stderr, flush=True)
    tracker = UsageTracker(delivery)
    try:
        while True:
            sample_usage(tracker, idle_threshold)
            time.sleep(1)
    except KeyboardInterrupt:
        sample_usage(tracker, idle_threshold, stopping=True)
        tracker.print_summary()
    finally:
        if delivery is not None:
            delivery.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Track active Windows application usage.")
    parser.add_argument(
        "--idle-seconds",
        type=float,
        default=DEFAULT_IDLE_SECONDS,
        help="seconds without input before pausing (default: 60)",
    )
    parser.add_argument(
        "--share-usage",
        action="store_true",
        help="save app sessions in a local queue and send them to 127.0.0.1:8000",
    )
    args = parser.parse_args()
    if not math.isfinite(args.idle_seconds) or args.idle_seconds <= 0:
        parser.error("--idle-seconds must be a positive finite number")
    main(args.idle_seconds, share_usage=args.share_usage)
