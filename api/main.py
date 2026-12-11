from contextlib import asynccontextmanager, contextmanager
from datetime import date, datetime
from pathlib import Path
from typing import Annotated, Iterator
from uuid import UUID

from fastapi import FastAPI, HTTPException, Query, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from .analytics import application_detail, application_usage, range_usage, today_usage
from .database import (
    DEFAULT_DB_PATH, initialize_database, insert_session, list_sessions, session_matches,
)
from .focus import focus_router, initialize_focus
from .models import (
    AppDetail, AppUsageList, DailyUsage, HistoricalUsage, NonEmptyText, SessionCreate, SessionRecord,
    TaskCreate, TaskRecord, TaskUpdate,
)
from .tasks import (
    default_task_database, delete_task, get_task, initialize_tasks, insert_task, list_tasks, update_task,
)


CalendarDate = Annotated[str, Query(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")]


@contextmanager
def usage_dates(start_date: str, end_date: str) -> Iterator[tuple[date, date]]:
    try:
        start = date.fromisoformat(start_date)
        end = date.fromisoformat(end_date)
    except ValueError as error:
        raise HTTPException(422, "Enter valid calendar dates.") from error
    try:
        yield start, end
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


def create_app(db_path: Path = DEFAULT_DB_PATH, *, task_db_path: Path | None = None) -> FastAPI:
    if task_db_path is None:
        task_db_path = (default_task_database() if db_path == DEFAULT_DB_PATH
                        else db_path.with_name(f"{db_path.stem}.tasks.sqlite3"))
    @asynccontextmanager
    async def lifespan(_: FastAPI):
        initialize_database(db_path)
        initialize_tasks(task_db_path)
        initialize_focus(task_db_path)
        yield

    app = FastAPI(title="FocusLens AI Local API", lifespan=lifespan)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_: Request, error: RequestValidationError) -> JSONResponse:
        # Return field errors without echoing submitted usage data or non-finite numbers.
        details = [
            {key: item[key] for key in ("loc", "msg", "type")}
            for item in error.errors()
        ]
        return JSONResponse(status_code=422, content={"detail": details})

    app.include_router(focus_router(task_db_path))

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.post("/sessions", status_code=status.HTTP_201_CREATED)
    def create_session(session: SessionCreate) -> SessionRecord:
        record = insert_session(db_path, session)
        if record is None:
            detail = "session_id already exists"
            if session_matches(db_path, session):
                detail = "identical session already exists"
            raise HTTPException(status.HTTP_409_CONFLICT, detail)
        return record

    @app.get("/sessions")
    def get_sessions() -> list[SessionRecord]:
        return list_sessions(db_path)

    @app.get("/analytics/today")
    def get_today() -> DailyUsage:
        return today_usage(db_path, datetime.now())

    @app.get("/analytics/range")
    def get_range(start_date: CalendarDate, end_date: CalendarDate) -> HistoricalUsage:
        with usage_dates(start_date, end_date) as (start, end):
            return range_usage(db_path, start, end)

    @app.get("/analytics/apps")
    def get_apps(start_date: CalendarDate, end_date: CalendarDate) -> AppUsageList:
        with usage_dates(start_date, end_date) as (start, end):
            return application_usage(db_path, start, end)

    @app.get("/analytics/app")
    def get_app(start_date: CalendarDate, end_date: CalendarDate, app_name: NonEmptyText) -> AppDetail:
        with usage_dates(start_date, end_date) as (start, end):
            return application_detail(db_path, start, end, app_name)


    @app.get("/analytics/daily")
    def get_daily(date: CalendarDate) -> HistoricalUsage:
        return get_range(date, date)

    @app.post("/tasks", status_code=status.HTTP_201_CREATED)
    def create_task(task: TaskCreate) -> TaskRecord:
        return insert_task(task_db_path, task)

    @app.get("/tasks")
    def read_tasks() -> list[TaskRecord]:
        return list_tasks(task_db_path)

    @app.get("/tasks/{task_id}")
    def read_task(task_id: UUID) -> TaskRecord:
        task = get_task(task_db_path, task_id)
        if task is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Task not found.")
        return task

    @app.patch("/tasks/{task_id}")
    def change_task(task_id: UUID, changes: TaskUpdate) -> TaskRecord:
        task = update_task(task_db_path, task_id, changes)
        if task is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Task not found.")
        return task

    @app.delete("/tasks/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
    def remove_task(task_id: UUID) -> Response:
        if not delete_task(task_db_path, task_id):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Task not found.")
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    return app


app = create_app()
