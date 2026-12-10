# FocusLens AI

FocusLens AI checks the foreground Windows app once per second. When an app
session ends, it prints the executable name, local start and end times, and
duration in seconds. The tracker reads the time of the last Windows input
event and leaves window titles, URLs, screenshots, and keystrokes untouched.
Usage totals live in memory and output goes to the terminal. With explicit
opt-in, the tracker also saves completed sessions to the local API.

## Project files

- `README.md` explains how to set up, run, and test the tracker and local API.
- `.gitignore` tells Git to skip the virtual environment, local databases,
  environment files, logs, and private usage records.
- `tracker/main.py` contains the tracker.
- `tracker/delivery.py` stores pending sessions and sends them from a background thread.
- `tracker/test_main.py` checks timing, idle behavior, and shutdown with simulated inputs.
- `tracker/test_delivery.py` tests tracker delivery against a temporary queue and a loopback API.
- `tracker/requirements.txt` lists the two packages the tracker needs.
- `api/` contains the standalone local backend and API tests.
- `web/` contains the React dashboard, Vite configuration, and frontend tests.
- `.venv/` holds Python and packages for this project after setup.

In `main.py`, `get_active_app()` uses pywin32 to ask Windows which window is in
the foreground and which process owns it. A process is a running program.
psutil looks up that program's executable name. If the window closes or the
process can't be read during the lookup, the tracker ends the session at the
last confirmed active check and waits for an app it can identify.

`UsageTracker` starts a session when it sees an app and closes it on a switch
or pause. It records local timestamps for display and subtracts two
`time.monotonic()` readings to measure elapsed time. The monotonic clock
keeps moving forward even if the Windows clock is adjusted. Returning to an
app starts another session and adds its duration to the same app total.

`sample_usage()` uses Windows `GetLastInputInfo` to check how long it has been
since the last input. The default cutoff is 60 seconds. If the tracker notices
the cutoff on its next check, it ends the session at the cutoff itself. Input
after a pause lets the next check start a fresh session.

The tracker checks that Windows is accepting input on the normal desktop
before and after reading the foreground application. It also treats
`LockApp.exe` and `CredentialUIBroker.exe` as pause signals, even if Windows
reports the normal desktop. If any check indicates a lock or an unavailable
desktop, the session ends at the last confirmed active check. This also
pauses tracking on secure screens such as some User Account Control prompts.
A lock and unlock that happen entirely between polls can be missed. Ending
at the last confirmed check can leave out about one second of active time
during normal polling. Brief app switches between checks can also be missed.

`main()` runs the checks and catches Ctrl+C. It closes any open session and
prints the total for each app, longest first. The last line shows overall
active usage, for example `Total active usage | 125.43 s (00:02:05)`. The
tracker adds the full session durations before rounding the display to two
decimal places for seconds and to the nearest whole second for HH:MM:SS.

## Set up and run

Use PowerShell in the project folder on Windows with Python 3.10 or newer.
The first command checks your Python version. Create `.venv` once, then use
its Python directly to install packages and run the tracker.

```powershell
py --version
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r tracker\requirements.txt
.\.venv\Scripts\python.exe tracker\main.py
```

To run with a shorter idle cutoff for testing:

```powershell
.\.venv\Scripts\python.exe tracker\main.py --idle-seconds 5
```

## Test it

Run the automated tests from the project folder:

```powershell
.\.venv\Scripts\python.exe -m unittest -v tracker.test_main
```

For a manual test, open two apps and run with a short idle cutoff:

```powershell
Start-Process notepad.exe
Start-Process calc.exe
.\.venv\Scripts\python.exe tracker\main.py --idle-seconds 5
```

1. Switch to Notepad for two seconds, then Calculator for two seconds, then
   back to Notepad. Each switch should print the previous app's session.
2. Move the mouse in Notepad, then leave the mouse and keyboard alone for
   ten seconds. Expect one session to close around the five-second idle
   cutoff. Move the mouse again to resume tracking.
3. Press Win+L and stay locked for at least ten seconds. Unlock and use an
   app for two seconds. The locked interval should be absent from app time,
   and neither lock-screen executable should appear in the output.
4. Return to PowerShell, wait two seconds, then press Ctrl+C. Check that the
   final session prints and the summary lists apps from highest to lowest
   total time, followed by the overall total in both formats. Windows reports
   executable names, which can differ from
   the names shown in the Start menu.

## Phase 3A local API

The API accepts sessions from Swagger or from a tracker started with
`--share-usage`. Uvicorn listens on `127.0.0.1:8000`, which is reachable from
the same computer.

| File | What it does |
| --- | --- |
| `api/__main__.py` | Starts Uvicorn when you run `python -m api`. |
| `api/main.py` | Creates the FastAPI app, initializes SQLite at startup, and connects each URL to a Python function. |
| `api/models.py` | Uses Pydantic to validate requests and describe response fields. |
| `api/database.py` | Reads and writes the table with Python's built-in `sqlite3`. SQL uses `?` placeholders to pass values separately from the query. |
| `api/analytics.py` | Finds today's local midnight boundaries and sums session time within them. |
| `api/test_api.py` | Tests the API with a new temporary SQLite file per test. |
| `api/requirements.txt` and `api/requirements-test.txt` | List backend and test dependencies. |

### Database and validation

The API creates `api/data/focuslens.sqlite3` at startup. The
`application_usage_sessions` table stores one row per session.

| Column | SQLite type | Meaning |
| --- | --- | --- |
| `session_id` | TEXT, primary key | The caller's unique ID. SQLite enforces uniqueness even when requests arrive together. |
| `app_name` | TEXT | An application name such as `notepad.exe`. |
| `start_time` | TEXT | When the session began, stored in UTC. |
| `end_time` | TEXT | When the session ended, stored in UTC. |
| `duration_seconds` | REAL | Positive, finite elapsed seconds, including fractions. |
| `created_at` | TEXT | When the API saved the row, generated by the server in UTC. |

Send timestamps with an explicit UTC offset such as `+05:30` or `Z`.
The end must follow the start. Duration must match the timestamp interval
within 0.01 seconds to allow for rounding. IDs and application names must
contain text after trimming spaces. The Git ignore rules cover the database,
SQLite sidecar files, and usage exports with names like `usage.json`.

### Endpoints

| Request | Result |
| --- | --- |
| `GET /health` | Returns `{"status":"ok"}` once the app has started. |
| `POST /sessions` | Saves a session and returns it with HTTP 201. Invalid data returns 422. A repeated ID returns 409 and keeps the original row. The response identifies whether the submitted data matches the saved row. |
| `GET /sessions` | Returns all saved sessions, newest start time first. |
| `GET /analytics/today` | Returns the local `date`, `total_active_seconds`, and an `applications` list sorted by descending `duration_seconds`. |

Analytics uses the computer's local calendar day. If an app session runs from
11:59 p.m. to 12:02 a.m., the new day gets 120 seconds. Analytics uses the
timestamp interval clipped to the day. When sessions overlap, the earlier
start gets the shared time. If start times match, the lower session ID sorts
first. Each second contributes once across the total and application breakdown.

### Run and test in PowerShell

From the project folder, create the virtual environment if needed, install
the API and test dependencies, and start the server.

```powershell
if (-not (Test-Path .\.venv\Scripts\python.exe)) { py -m venv .venv }
.\.venv\Scripts\python.exe -m pip install -r api\requirements-test.txt
.\.venv\Scripts\python.exe -m api
```

Open the [interactive API docs](http://127.0.0.1:8000/docs) or use a second
PowerShell window to try all four endpoints with a sample session.

```powershell
$baseUrl = 'http://127.0.0.1:8000'
Invoke-RestMethod "$baseUrl/health"

$endedAt = [DateTimeOffset]::Now
$body = @{
    session_id = [Guid]::NewGuid().ToString()
    app_name = 'example.exe'
    start_time = $endedAt.AddSeconds(-30).ToString('o')
    end_time = $endedAt.ToString('o')
    duration_seconds = 30
} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$baseUrl/sessions" -ContentType 'application/json' -Body $body
Invoke-RestMethod "$baseUrl/sessions"
Invoke-RestMethod "$baseUrl/analytics/today" | ConvertTo-Json -Depth 4
```

The sample request writes a row to the local database. To test with disposable
data, run the automated suite from the project folder. The suite starts its
own app and cleans up its temporary databases. You can run it without Uvicorn.

```powershell
.\.venv\Scripts\python.exe -m unittest -v api.test_api
```

## Phase 3B tracker integration

Run these commands from the project folder in **PowerShell window 1**.

```powershell
if (-not (Test-Path .\.venv\Scripts\python.exe)) { py -m venv .venv }
.\.venv\Scripts\python.exe -m pip install -r tracker\requirements.txt -r api\requirements-test.txt
.\.venv\Scripts\python.exe -m api
```

In **PowerShell window 2**, open the same project folder and start the tracker
with explicit consent to save and send app sessions.

```powershell
.\.venv\Scripts\python.exe tracker\main.py --share-usage
```

Omit `--share-usage` to run in terminal-only mode. That mode leaves pending
sessions on disk until you run again with the flag. The tracker sends only the
executable name, session UUID, start and end times, and duration. The HTTP
connection goes directly to `127.0.0.1:8000`. The tracker collects no
screenshots, keystrokes, window titles, or URLs.

The tracker commits each completed session to a queue in
`%LOCALAPPDATA%\FocusLensAI\private_usage\pending.sqlite3` before sending.
The queue lives outside the repository. Git also ignores SQLite files,
sidecar files, and `private_usage` folders in the project. A background
thread retries pending records while sharing is enabled, including records
from earlier runs. It clears an entry after a successful insert or a
confirmed identical retry. A conflicting ID with different data stays in
the queue so you can investigate it.

The terminal still displays the observed wall-clock timestamps and elapsed
duration. For upload, the tracker converts the observed start to UTC and
adds the monotonic elapsed duration to calculate the end. A wall-clock
adjustment therefore cannot produce a negative interval or invalidate the
upload. If the clock moves backward and two sessions end up covering the
same time, analytics counts the overlapping portion once.

Ctrl+C closes the final active session and commits it to the queue before
printing the summary. The tracker gives the background worker a brief
chance to send before exiting. Any outstanding entries remain queued for
the next run with `--share-usage`.

### Check delivery manually

1. With the API and tracker running, use two apps for a few seconds each.
   Watch the completed session lines in PowerShell. Run these commands in
   a third window to see stored sessions and today's totals.

   ```powershell
   Invoke-RestMethod 'http://127.0.0.1:8000/sessions' | ConvertTo-Json -Depth 4
   Invoke-RestMethod 'http://127.0.0.1:8000/analytics/today' | ConvertTo-Json -Depth 4
   ```

2. Stop the API with Ctrl+C in window 1. Switch apps again. The tracker
   should keep printing sessions and report that delivery is pending.
3. Press Ctrl+C in the tracker window while the API is still stopped. Check
   the final session and summary. Restart the API in window 1, then start
   the tracker again with `--share-usage` in window 2. Check `GET /sessions`
   for the offline sessions, including the final one. Refresh the results
   and verify each session UUID appears once.
4. For a live recovery check, repeat the outage and restart the API while
   leaving the tracker running. Pending sessions should arrive on a retry.
5. To check consent, start the tracker without the flag and switch apps.
   The terminal should show sessions while the API receives no new rows
   from that tracker run.

Run all automated tests from the project folder. The integration tests use
temporary databases and start an API on a temporary loopback port.

```powershell
.\.venv\Scripts\python.exe -m unittest -v tracker.test_main api.test_api tracker.test_delivery
```

### Remove the Swagger sample

This optional command deletes only the row whose ID is exactly `test-001`.
It leaves all other sessions intact and can be run again safely.

```powershell
.\.venv\Scripts\python.exe -m api.remove_sample_session --confirm
```

## Phase 4A React dashboard

The dashboard reads today's analytics from the same local API as the tracker.
React Router provides navigation for Dashboard, App Usage, Analytics,
Focus Timer, Tasks, and Settings. Dashboard is functional, and the other
five pages are labelled placeholders.

The dashboard shows active screen time, the number of applications, the
most-used application, and two Recharts views of application usage. It reads
the totals calculated by FastAPI, translates common executable names such as
`code.exe` to readable labels, and refreshes every 10 seconds while the
dashboard is open. If the API becomes unavailable, the last successful
snapshot stays on screen with a stale-data notice until a request succeeds.
An empty day shows zero active time and zero applications.

### Start the API and dashboard

Use Node.js 20.19+ on the 20.x line or 22.12+ and Python 3.10+. In
**PowerShell window 1**, from the project folder:

```powershell
if (-not (Test-Path .\.venv\Scripts\python.exe)) { py -m venv .venv }
.\.venv\Scripts\python.exe -m pip install -r api\requirements.txt
.\.venv\Scripts\python.exe -m api
```

In **PowerShell window 2**, from the same folder:

```powershell
npm.cmd --prefix web ci
npm.cmd --prefix web run dev
```

Open [the local dashboard](http://127.0.0.1:5173/). Vite serves React and
forwards only the dashboard analytics path to FastAPI on `127.0.0.1:8000`.
Both servers listen on loopback. The browser reads JSON over HTTP, and
FastAPI owns the SQLite file.

To see new data, use the tracker with `--share-usage` as shown in Phase 3B.
Switch apps to complete a session and allow up to 10 seconds for it to
appear. To check reconnection, stop the backend with Ctrl+C, wait for the
offline indicator, then restart it. The dashboard should recover on its own.
Resize the browser or use its mobile view to check the collapsible navigation.

### Test and build

```powershell
npm.cmd --prefix web test
npm.cmd --prefix web run build
npm.cmd --prefix web run preview
```

The production build goes to `web/dist/`. The optional local preview serves
that build at `http://127.0.0.1:4173/` and uses the same analytics proxy.
Keep FastAPI running in the other window for live data in preview.
