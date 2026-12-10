"""Remove the single Phase 3A Swagger sample by its fixed session ID."""

import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from .database import DEFAULT_DB_PATH


def remove_sample(path: Path) -> bool:
    # Read/write mode requires an existing database, so cleanup cannot create a new one.
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=rw", uri=True)) as db, db:
        result = db.execute(
            "DELETE FROM application_usage_sessions WHERE session_id = ?", ("test-001",)
        )
        return result.rowcount == 1


def main() -> None:
    parser = argparse.ArgumentParser(description="Remove only the session with ID test-001.")
    parser.add_argument("--confirm", action="store_true", help="delete the sample row")
    args = parser.parse_args()
    if not args.confirm:
        parser.error("Use --confirm to delete session test-001.")
    if not DEFAULT_DB_PATH.is_file():
        print("Local API database does not exist.")
        return
    print("Removed session test-001." if remove_sample(DEFAULT_DB_PATH)
          else "No session with ID test-001 was found.")


if __name__ == "__main__":
    main()
