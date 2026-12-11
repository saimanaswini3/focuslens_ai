from datetime import date, datetime, timezone
import re
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints
from pydantic import field_validator, model_validator


NonEmptyText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class SessionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    session_id: NonEmptyText
    app_name: NonEmptyText
    start_time: AwareDatetime
    end_time: AwareDatetime
    duration_seconds: Annotated[float, Field(gt=0, allow_inf_nan=False)]

    @field_validator("start_time", "end_time", mode="before")
    @classmethod
    def parse_timestamp(cls, value: object) -> datetime:
        if isinstance(value, datetime):
            return value
        if not isinstance(value, str):
            raise ValueError("Use an ISO 8601 timestamp with a UTC offset.")
        if value.endswith("Z"):
            value = value[:-1] + "+00:00"
        try:
            timestamp = datetime.fromisoformat(value)
            if timestamp.utcoffset() is not None:
                return timestamp.astimezone(timezone.utc)
        except (ValueError, OverflowError):
            pass
        raise ValueError("Use an ISO 8601 timestamp with a UTC offset.")

    @model_validator(mode="after")
    def validate_interval(self) -> "SessionCreate":
        elapsed = (self.end_time - self.start_time).total_seconds()
        if elapsed <= 0:
            raise ValueError("end_time must be after start_time.")
        if abs(self.duration_seconds - elapsed) > 0.01:
            raise ValueError("duration_seconds must match the interval within 0.01 seconds.")
        return self


class SessionRecord(SessionCreate):
    created_at: AwareDatetime


class AppUsage(BaseModel):
    app_name: str
    duration_seconds: float


class DailyUsage(BaseModel):
    date: date
    total_active_seconds: float
    applications: list[AppUsage]


class HistoricalUsage(BaseModel):
    start_date: date
    end_date: date
    total_active_seconds: float
    daily_usage: list[DailyUsage]
    applications: list[AppUsage]
    daily_average_seconds: float
    most_used_application: AppUsage | None


class AppSummary(AppUsage):
    session_count: int


class AppUsageList(BaseModel):
    total_active_seconds: float
    applications: list[AppSummary]


class DailyAppUsage(BaseModel):
    date: date
    duration_seconds: float


class RecentAppSession(BaseModel):
    session_id: str
    start_time: AwareDatetime
    end_time: AwareDatetime
    active_seconds: float


class AppDetail(BaseModel):
    app_name: str
    daily_usage: list[DailyAppUsage]
    recent_sessions: list[RecentAppSession]


TaskCategory = Literal["Study", "Coding", "Project", "Work", "Personal"]
TaskPriority = Literal["High", "Medium", "Low"]
TaskStatus = Literal["Pending", "In Progress", "Completed"]
TaskTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00]*$")]
TaskDescription = Annotated[str, StringConstraints(strip_whitespace=True, max_length=5000, pattern=r"^[^\x00]*$")]


def parse_due_date(value: object) -> date:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Use a calendar date in YYYY-MM-DD format.")
    return date.fromisoformat(value)


class TaskCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    title: TaskTitle
    description: TaskDescription | None = None
    category: TaskCategory
    priority: TaskPriority
    due_date: date
    status: TaskStatus = "Pending"

    _parse_due_date = field_validator("due_date", mode="before")(parse_due_date)


class TaskUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    title: TaskTitle | None = None
    description: TaskDescription | None = None
    category: TaskCategory | None = None
    priority: TaskPriority | None = None
    due_date: date | None = None
    status: TaskStatus | None = None

    _parse_due_date = field_validator("due_date", mode="before")(parse_due_date)

    @model_validator(mode="after")
    def validate_changes(self) -> "TaskUpdate":
        if not self.model_fields_set:
            raise ValueError("Provide at least one field to update.")
        for field in self.model_fields_set - {"description"}:
            if getattr(self, field) is None:
                raise ValueError(f"{field} cannot be null.")
        return self


class TaskRecord(BaseModel):
    task_id: UUID
    title: TaskTitle
    description: TaskDescription | None
    category: TaskCategory
    priority: TaskPriority
    due_date: date
    status: TaskStatus
    created_at: AwareDatetime
    updated_at: AwareDatetime
    completed_at: AwareDatetime | None
