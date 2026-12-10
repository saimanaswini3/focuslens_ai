# FocusLens AI

FocusLens AI checks the foreground Windows app once per second. When an app
session ends, it prints the executable name, local start and end times, and
duration in seconds. The tracker reads the time of the last Windows input
event and leaves window titles, URLs, screenshots, and keystrokes untouched.
Usage totals live in memory and output goes to the terminal.

## Project files

- `README.md` explains how to set up, run, and test the tracker.
- `.gitignore` tells Git to skip the virtual environment, local databases,
  environment files, logs, and private usage records.
- `tracker/main.py` contains the tracker.
- `tracker/test_main.py` checks timing, idle behavior, and shutdown with simulated inputs.
- `tracker/requirements.txt` lists the two packages the tracker needs.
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
