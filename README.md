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
| `api/analytics.py` | Finds local midnight boundaries and calculates daily and historical usage. |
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
PowerShell window to try the original API endpoints with a sample session.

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
Focus Timer, Tasks, and Settings. Dashboard, App Usage, Analytics, Focus Timer, and Tasks are functional.
Settings is a labelled placeholder.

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
forwards the allowlisted analytics, task, and focus paths to FastAPI on `127.0.0.1:8000`.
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


## Phase 4B Historical Screen-Time Analytics

Open **Analytics** from the sidebar. Choose **Today**, **Yesterday**,
**Last 7 Days**, **Last 30 Days**, or **Custom Date Range**. The rolling
ranges include today. Both custom dates are inclusive, with a maximum of
366 calendar days. The browser and API use the same computer's local dates.

| Request | Result |
| --- | --- |
| `GET /analytics/daily?date=YYYY-MM-DD` | Historical summary for one day. |
| `GET /analytics/range?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD` | Historical summary for an inclusive date range. |

Both responses contain `start_date`, `end_date`, `total_active_seconds`,
`daily_usage` (one row per date, including dates with zero usage),
`applications` (sorted by time, longest first), `daily_average_seconds`,
and `most_used_application` (null when there is no usage). Each daily
row also contains that day's application list. The average divides the total
by all selected calendar days. Invalid dates, reversed ranges, and oversized
ranges return HTTP 422. The dashboard's today endpoint keeps its original
response.

SQLite stores session times in UTC. The API finds each midnight in the
computer's local time zone, reads matching sessions through a parameterized
query, and splits sessions at those boundaries. It counts overlapping time
once, using the earlier start and then the session ID to break ties. The
browser displays those totals in summary cards and Recharts. Only completed
sessions saved to the local SQLite database contribute to the results.
The Analytics page refreshes every 10 seconds and can show the last
successful snapshot for the selected dates while the API reconnects.

### Manually check historical analytics

1. Start the API and web server using the Phase 4A commands. Start the
   tracker with `--share-usage`, use two apps, then switch away from each
   to complete its session.
2. Open Analytics and select **Today**. Check the summary, daily chart,
   and application charts. Compare the total with Dashboard or the response
   from `GET /analytics/today`.
3. Select **Yesterday**, **Last 7 Days**, and **Last 30 Days**. Check that
   the header shows the expected dates and includes today for the rolling
   ranges. Days without records contribute zero to the chart and average.
4. Choose **Custom Date Range**, enter dates, and select **Apply dates**.
   Try a range with records, a range with no records, and an end date before
   the start date. The reversed range should show a validation message.
5. Stop the API, wait up to 15 seconds, and check the offline message.
   Restart the API and check that Analytics reconnects. Narrow the browser
   window to check that the controls and charts fit below the navigation.

```powershell
.\.venv\Scripts\python.exe -m unittest -v tracker.test_main api.test_api tracker.test_delivery
npm.cmd --prefix web test
npm.cmd --prefix web run build
```

## Phase 4C Detailed App Usage

Open **App Usage** from the sidebar and choose a date range. The list shows
each recorded executable with a readable name, a local icon, active time,
share of total active time, and session count. Search matches the displayed
name or executable. Sorting uses longest active time, alphabetical display
name, or highest session count. Search narrows the displayed list while the
percentage still uses total active time for the entire selected range.

Select an app to open its daily chart and up to 20 recent sessions, ordered
by latest recorded end time. Dates with no active time appear as zero.
Session timestamps are displayed in local time and clipped to the selected
range. A record that crosses midnight counts as one session while its active
time is split by day. A fully overlapped session still counts as a record
and contributes zero active time. The app list and details refresh every
10 seconds and identify stale results during an API outage.

Both endpoints use inclusive local dates and the same date validation and
overlap rules as Historical Analytics.

| Request | Result |
| --- | --- |
| `GET /analytics/apps?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD` | Range active total and each application's duration and recorded session count. |
| `GET /analytics/app?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD&app_name=notepad.exe` | Selected executable's daily active usage and recent sessions with clipped timestamps and attributed active duration. |

The API uses the existing SQLite records and the same parameterized range
query. The browser talks to the loopback API through Vite's allowlisted
proxy. Icons ship with the frontend. The API launcher disables HTTP access
logs so selecting an app does not write its executable name to the console.

### Manually check App Usage

1. Start the API and web server as described in Phase 4A. Run the tracker
   with `--share-usage`, switch between two apps a few times, then open
   **App Usage → Today**.
2. Check that the recorded apps show names, icons, durations, shares, and
   session counts. Search by display name and executable, then clear the
   search and try all three sort options.
3. Select an app. Check its daily chart and recent session times. Compare its
   active duration with the same app and range under **Analytics**. Close
   the details or select another app.
4. Try **Yesterday**, both rolling presets, and a custom range. Check a
   range with no records and a reversed range. Try a search with no matches.
5. Stop and restart the local API to check the offline message and automatic
   recovery. On a narrow browser window, select an app and check that the
   list and detail views fit vertically.

```powershell
.\.venv\Scripts\python.exe -m unittest -v tracker.test_main api.test_api tracker.test_delivery
npm.cmd --prefix web test
npm.cmd --prefix web run build
```

## Phase 5 To-do List and Task Management

Start the same local API and web server described in Phase 4A. Open
**Tasks** in the sidebar. No tracker process is needed to use Tasks.
On startup the API creates a `tasks` table in
`%LOCALAPPDATA%\FocusLensAI\private_tasks\tasks.sqlite3`, outside the project
folder and separate from screen-time records. Restarting the API or browser
keeps your saved tasks. The browser sends task data only to the local API through the Vite
proxy.

Each task has a stable UUID, a title, an optional description, a category
(Study, Coding, Project, Work, or Personal), a priority, a due date, and a
status. The API sets the created and updated timestamps in UTC. Completing
a task also sets its completion timestamp. Editing a completed task keeps
that timestamp, reopening clears it, and completing it again records a new
one. Future focus sessions can refer to the task by its UUID.

| Request | Result |
| --- | --- |
| `POST /tasks` | Creates a task and returns its record with HTTP 201. |
| `GET /tasks` | Lists saved tasks in due-date order. |
| `GET /tasks/{task_id}` | Returns one task. |
| `PATCH /tasks/{task_id}` | Updates only the supplied fields. Send `description: null` to clear the description. |
| `DELETE /tasks/{task_id}` | Removes one task and returns HTTP 204. |

Dates use `YYYY-MM-DD` and refer to the computer's local calendar. Create
requests require a title, category, priority, and due date. Status defaults
to `Pending`. Invalid fields return HTTP 422, and a valid UUID with no
matching task returns HTTP 404. The API passes task fields to SQLite using
parameterized queries.

The summary covers all saved tasks. Pending includes both Pending and In
Progress. Overdue counts unfinished tasks due before today. **Today** and
**Upcoming** show unfinished tasks due today and after today, respectively.
**Completed** shows finished tasks, and **All Tasks** includes overdue tasks.
Search, priority and status filters, and due-date sorting operate on the
chosen view.

### Manually check Tasks

1. Open **Tasks → New task** and create tasks with dates before, on, and
   after today. Use different categories and priorities. Check the summary,
   overdue label, and Today and Upcoming views.
2. Search by title, category, or description. Try both filters and reverse
   the due-date sort. Edit a task and set it to **In Progress**.
3. Complete a task and check the progress bar and **Completed** view.
   Reopen it and check that it returns to Pending. Select **Delete**,
   cancel once, then confirm and check that the task is removed.
4. Restart the API and reload the browser. Check that saved changes are
   still present. With Tasks open, stop the API and try refreshing or
   saving an edit. Check the offline message, then restart the API and
   verify the page reconnects. Check the page in a narrow browser window.

```powershell
.\.venv\Scripts\python.exe -m unittest -v tracker.test_main api.test_api tracker.test_delivery api.test_tasks
npm.cmd --prefix web test
npm.cmd --prefix web run build
```

## Phase 6 Pomodoro Timer and Focus Sessions

Start the local API and frontend using the Phase 4A commands, then open
**Focus Timer**. The default modes are **Focus** (25 minutes), **Short
break** (5 minutes), and **Long break** (15 minutes). Change the duration to
any whole number from 1 to 240 minutes before starting. You can pause,
resume, end early and save the time recorded so far, or reset and discard
the current attempt after confirming. A completed long break resets the
long-break suggestion, which appears after four completed focus timers.
The countdown ring fills as the timer runs and shows both remaining time
and elapsed time inside the circle. **Stopwatch** counts up without a
planned duration or automatic finish. Use **End session** to save it, and
use **Pause** and **Resume** to exclude interruptions.

The timer remembers when it last started or resumed. It calculates the
remaining time from the clock, so a slow or sleeping browser tab does not
extend the timer. Paused intervals are excluded from focused minutes.
Only one timer can run across tabs using the same FocusLens address and
browser profile. Use a current browser with Web Locks support and keep
using the same local URL. Active timer state, the daily goal, and queued
records are kept in that browser's local storage. The optional tone may
require interaction with the app after a reload because browsers can block
automatic audio.

If the API is unavailable when a timer finishes or ends early, the browser
keeps the full session in its local queue and retries automatically while
FocusLens is open. Reopening FocusLens also retries. Each record has a
unique ID, so retrying the same record cannot duplicate it. Keep browser
site data until pending records have synced. The API stores synced
sessions in a separate `focus_sessions` table beside the private tasks
table in `%LOCALAPPDATA%\FocusLensAI\private_tasks\tasks.sqlite3`.

| Request | Result |
| --- | --- |
| `PUT /focus/sessions/{session_id}` | Saves a validated timer record. Repeating the same record returns the saved result. Different data with that ID returns HTTP 409. |
| `GET /focus/history?limit=20&offset=0` | Returns today's focus time and completion count, focus time per task, and a page of session history. |

Focus history shows timer mode, timestamps, completion status, and
focused duration for Focus and Stopwatch modes. The API counts time spent
running in either mode, including time before an early end. Breaks and paused time
are excluded. Focus time crossing midnight is split between local calendar
days, and completed sessions count on the date they finish. The Dashboard
displays this focus summary separately from tracked application screen
time. Data waiting to sync is flagged and appears in saved totals and
history after the API accepts it.

Choose a pending or in-progress task when starting a Focus timer, or
choose **No task**. The Tasks page shows saved focus time per task.
After a session you can complete its associated task from the Focus Timer.
A historical session keeps the task ID and the title recorded when the
timer started, including after that task is edited or deleted. Stopwatch
also supports these task features. A Stopwatch session with recorded
focus time counts toward the daily completed-session total and leaves
the four-Pomodoro long-break suggestion unchanged.

### Manually check the Focus Timer

1. Select the three timer modes and check the default durations. Set Focus
   to one minute and start it. Switch to Dashboard, return, and reload the
   page. Open FocusLens at the same URL in a second tab and check that it
   shows the same timer and cannot start another one.
2. Pause the timer for several seconds, refresh, and confirm the display
   stays paused. Resume it and leave the tab inactive past the deadline.
   Return and check that the timer finished at the expected time and saved
   exactly one minute of focus. Try **End session** and **Reset** separately.
3. Start a Focus timer with a pending task. Finish it, check its total on
   Tasks, and complete it from the timer page. Delete the task and confirm
   that session history still shows its saved title.
4. Save a daily goal and compare the Focus Timer progress with the separate
   focus summary on Dashboard. Complete four short custom Focus timers
   and check the long-break suggestion. Try the sound checkbox with audio
   enabled in your browser.
5. Stop the API before a timer finishes. Check the pending-sync message,
   reload, then restart the API and confirm the record appears once. Restart
   again and check that history and accumulated focus time are still there.
6. Switch to **Stopwatch** and start from zero. Pause after a few seconds,
   reload the page, then resume. Select **End session** and verify that
   history shows the running time only and the daily focus total increases
   by that amount.

```powershell
.\.venv\Scripts\python.exe -m unittest -v tracker.test_main api.test_api tracker.test_delivery api.test_tasks api.test_focus
npm.cmd --prefix web test
npm.cmd --prefix web run build
git diff --check
```