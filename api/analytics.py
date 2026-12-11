from bisect import bisect_right
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from math import fsum
from pathlib import Path

from .database import list_sessions
from .models import (
    AppDetail, AppSummary, AppUsage, AppUsageList, DailyAppUsage, DailyUsage,
    HistoricalUsage, RecentAppSession, SessionRecord,
)


MAX_RANGE_DAYS = 366


def local_midnight(day: date) -> datetime:
    return datetime.combine(day, time.min).astimezone(timezone.utc)


def summarize_apps(durations: dict[str, list[float]]) -> list[AppUsage]:
    applications = [
        AppUsage(app_name=app, duration_seconds=fsum(parts))
        for app, parts in durations.items()
    ]
    return sorted(applications, key=lambda app: (-app.duration_seconds, app.app_name))


@dataclass(frozen=True)
class AttributedSession:
    record: SessionRecord
    start: datetime
    end: datetime
    active_start: datetime


def load_range(
    path: Path, start_date: date, end_date: date
) -> tuple[list[date], list[datetime], list[AttributedSession]]:
    days = (end_date - start_date).days + 1
    if days < 1:
        raise ValueError("The end date must be on or after the start date.")
    if days > MAX_RANGE_DAYS:
        raise ValueError(f"Select at most {MAX_RANGE_DAYS} days.")

    try:
        dates = [start_date + timedelta(days=offset) for offset in range(days + 1)]
        # Resolve each boundary separately, including across daylight saving changes.
        boundaries = [local_midnight(day) for day in dates]
    except (OverflowError, OSError, ValueError) as error:
        raise ValueError("The selected dates are outside the supported calendar.") from error

    start, end = boundaries[0], boundaries[-1]
    covered_until = start
    records = sorted(
        list_sessions(path, interval=(start, end)),
        key=lambda session: (session.start_time, session.session_id),
    )
    sessions = []
    for record in records:
        begins = max(record.start_time, start)
        finishes = min(record.end_time, end)
        if begins >= finishes:
            continue
        # Earlier sessions own shared time. A fully covered record has zero active time.
        active_start = min(max(begins, covered_until), finishes)
        sessions.append(AttributedSession(record, begins, finishes, active_start))
        covered_until = max(covered_until, finishes)
    return dates[:-1], boundaries, sessions


def summarize_range(
    dates: list[date], boundaries: list[datetime], sessions: list[AttributedSession]
) -> HistoricalUsage:
    daily_durations = [defaultdict(list) for _ in dates]
    for session in sessions:
        begins, finishes = session.active_start, session.end
        if begins >= finishes:
            continue
        index = bisect_right(boundaries, begins) - 1
        while begins < finishes:
            segment_end = min(finishes, boundaries[index + 1])
            if segment_end > begins:
                daily_durations[index][session.record.app_name].append(
                    (segment_end - begins).total_seconds()
                )
            begins = segment_end
            index += 1

    daily_usage = []
    range_durations = defaultdict(list)
    for day, durations in zip(dates, daily_durations):
        applications = summarize_apps(durations)
        for app in applications:
            range_durations[app.app_name].append(app.duration_seconds)
        daily_usage.append(DailyUsage(
            date=day,
            total_active_seconds=fsum(app.duration_seconds for app in applications),
            applications=applications,
        ))

    applications = summarize_apps(range_durations)
    total = fsum(day.total_active_seconds for day in daily_usage)
    return HistoricalUsage(
        start_date=dates[0],
        end_date=dates[-1],
        total_active_seconds=total,
        daily_usage=daily_usage,
        applications=applications,
        daily_average_seconds=total / len(dates),
        most_used_application=applications[0] if applications else None,
    )


def range_usage(path: Path, start_date: date, end_date: date) -> HistoricalUsage:
    return summarize_range(*load_range(path, start_date, end_date))


def application_usage(path: Path, start_date: date, end_date: date) -> AppUsageList:
    dates, boundaries, sessions = load_range(path, start_date, end_date)
    history = summarize_range(dates, boundaries, sessions)
    counts = Counter(session.record.app_name for session in sessions)
    durations = {app.app_name: app.duration_seconds for app in history.applications}
    return AppUsageList(
        total_active_seconds=history.total_active_seconds,
        applications=[
            AppSummary(app_name=name, duration_seconds=durations.get(name, 0), session_count=count)
            for name, count in sorted(counts.items())
        ],
    )


def application_detail(
    path: Path, start_date: date, end_date: date, app_name: str
) -> AppDetail:
    dates, boundaries, sessions = load_range(path, start_date, end_date)
    matching = [session for session in sessions if session.record.app_name == app_name]
    history = summarize_range(dates, boundaries, matching)
    recent = sorted(matching, key=lambda session: session.record.end_time, reverse=True)[:20]
    return AppDetail(
        app_name=app_name,
        daily_usage=[
            DailyAppUsage(date=day.date, duration_seconds=day.total_active_seconds)
            for day in history.daily_usage
        ],
        recent_sessions=[
            RecentAppSession(
                session_id=session.record.session_id,
                start_time=session.start,
                end_time=session.end,
                active_seconds=(session.end - session.active_start).total_seconds(),
            )
            for session in recent
        ],
    )


def today_usage(path: Path, local_now: datetime) -> DailyUsage:
    today = local_now.date()
    return range_usage(path, today, today).daily_usage[0]
