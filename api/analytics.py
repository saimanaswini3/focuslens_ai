from collections import defaultdict
from datetime import datetime, time, timedelta, timezone
from math import fsum
from pathlib import Path

from .database import list_sessions
from .models import AppUsage, DailyUsage


def today_usage(path: Path, local_now: datetime) -> DailyUsage:
    today = local_now.date()
    # Resolve each midnight independently using the system's local time rules.
    start = datetime.combine(today, time.min).astimezone(timezone.utc)
    end = datetime.combine(today + timedelta(days=1), time.min).astimezone(timezone.utc)
    durations = defaultdict(list)
    covered_until = start
    sessions = sorted(
        list_sessions(path, interval=(start, end)),
        key=lambda session: (session.start_time, session.session_id),
    )
    for session in sessions:
        # Earlier sessions own shared time. Each later session can add only its uncovered tail.
        begins = max(session.start_time, covered_until)
        finishes = min(session.end_time, end)
        if finishes > begins:
            durations[session.app_name].append((finishes - begins).total_seconds())
            covered_until = finishes

    applications = [
        AppUsage(app_name=app, duration_seconds=fsum(parts))
        for app, parts in durations.items()
    ]
    applications.sort(key=lambda app: (-app.duration_seconds, app.app_name))
    return DailyUsage(
        date=today,
        total_active_seconds=fsum(app.duration_seconds for app in applications),
        applications=applications,
    )
