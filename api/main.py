from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from .analytics import today_usage
from .database import (
    DEFAULT_DB_PATH, initialize_database, insert_session, list_sessions, session_matches,
)
from .models import DailyUsage, SessionCreate, SessionRecord


def create_app(db_path: Path = DEFAULT_DB_PATH) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_: FastAPI):
        initialize_database(db_path)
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

    return app


app = create_app()
