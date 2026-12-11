import os
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID, uuid4

from .database import utc_text
from .models import TaskCreate, TaskRecord, TaskUpdate


def default_task_database() -> Path:
    local_data = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    return local_data / "FocusLensAI" / "private_tasks" / "tasks.sqlite3"


def initialize_tasks(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS tasks (
                task_id TEXT PRIMARY KEY NOT NULL,
                title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
                description TEXT CHECK (length(description) <= 5000),
                category TEXT NOT NULL CHECK (category IN ('Study', 'Coding', 'Project', 'Work', 'Personal')),
                priority TEXT NOT NULL CHECK (priority IN ('High', 'Medium', 'Low')),
                due_date TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('Pending', 'In Progress', 'Completed')),
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                completed_at TEXT,
                CHECK ((status = 'Completed') = (completed_at IS NOT NULL))
            )
        """)


def list_tasks(path: Path) -> list[TaskRecord]:
    with closing(sqlite3.connect(path)) as connection:
        connection.row_factory = sqlite3.Row
        rows = connection.execute("SELECT * FROM tasks ORDER BY due_date, created_at, task_id")
        return [TaskRecord(**dict(row)) for row in rows]


def get_task(path: Path, task_id: UUID) -> TaskRecord | None:
    with closing(sqlite3.connect(path)) as connection:
        connection.row_factory = sqlite3.Row
        row = connection.execute("SELECT * FROM tasks WHERE task_id = ?", (str(task_id),)).fetchone()
        return TaskRecord(**dict(row)) if row else None


def insert_task(path: Path, task: TaskCreate) -> TaskRecord:
    task_id = uuid4()
    now = datetime.now(timezone.utc)
    completed_at = now if task.status == "Completed" else None
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute("""
            INSERT INTO tasks (task_id, title, description, category, priority,
                               due_date, status, created_at, updated_at, completed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            str(task_id), task.title, task.description, task.category, task.priority,
            task.due_date.isoformat(), task.status, utc_text(now), utc_text(now),
            utc_text(completed_at) if completed_at else None,
        ))
    return TaskRecord(
        task_id=task_id, **task.model_dump(), created_at=now, updated_at=now, completed_at=completed_at,
    )


def update_task(path: Path, task_id: UUID, changes: TaskUpdate) -> TaskRecord | None:
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.row_factory = sqlite3.Row
        # Lock before reading so simultaneous patches merge with the latest saved fields.
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute("SELECT * FROM tasks WHERE task_id = ?", (str(task_id),)).fetchone()
        if row is None:
            return None
        previous = TaskRecord(**dict(row))
        now = max(datetime.now(timezone.utc), previous.updated_at)
        updated = previous.model_copy(update=changes.model_dump(exclude_unset=True))
        updated.updated_at = now
        updated.completed_at = (previous.completed_at or now) if updated.status == "Completed" else None
        connection.execute("""
            UPDATE tasks
            SET title = ?, description = ?, category = ?, priority = ?, due_date = ?,
                status = ?, updated_at = ?, completed_at = ?
            WHERE task_id = ?
        """, (
            updated.title, updated.description, updated.category, updated.priority,
            updated.due_date.isoformat(), updated.status, utc_text(now),
            utc_text(updated.completed_at) if updated.completed_at else None, str(task_id),
        ))
        return updated


def delete_task(path: Path, task_id: UUID) -> bool:
    with closing(sqlite3.connect(path)) as connection, connection:
        result = connection.execute("DELETE FROM tasks WHERE task_id = ?", (str(task_id),))
        return result.rowcount == 1
