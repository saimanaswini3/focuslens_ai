from datetime import date, datetime, timezone
from typing import Annotated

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
