import { useEffect, useState } from 'react'
import FocusSummary from './FocusSummary.jsx'
import { useFocus } from './FocusProvider.jsx'
import { activeTime, formatCountdown, formatElapsed, isFocusMode, remainingTime, timerModes } from './focusTimer.js'
import { useTasks } from './useTasks.js'
import { formatDuration } from './usage.js'

const formatDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function History() {
  const { history, connection, setPage, page } = useFocus()
  const current = history?.page === page ? history : null
  return (
    <section className="surface chart-card focus-history" aria-label="Focus session history">
      <h2>Session history</h2>
      {!current && connection !== 'offline' && connection !== 'error' && <p role="status">Loading sessions</p>}
      {current?.sessions.length === 0 && <p className="muted">No sessions recorded yet.</p>}
      {current?.sessions.length > 0 && (
        <ol className="app-usage-sessions focus-session-list">
          {current.sessions.map((session) => (
            <li key={session.session_id}>
              <div>
                <strong>{timerModes[session.mode].label}</strong>
                {session.task_title && <span> · {session.task_title}</span>}
                <div className="muted">
                  <time dateTime={session.start_time}>{formatDateTime.format(new Date(session.start_time))}</time>
                  {' to '}
                  <time dateTime={session.end_time}>{formatDateTime.format(new Date(session.end_time))}</time>
                </div>
              </div>
              <div>
                <span>{session.status === 'completed' ? 'Completed' : 'Ended early'}</span>
                <div className="muted">
                  {isFocusMode(session.mode) && `${formatDuration(session.actual_focused_ms / 1000)} focused`}
                  {session.mode === 'focus' && ' · '}
                  {session.planned_minutes !== null && `${session.planned_minutes}m planned`}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
      {(page > 0 || current?.has_more) && (
        <div className="task-actions">
          <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Newer sessions</button>
          <button type="button" disabled={!current?.has_more || connection !== 'online'}
            onClick={() => setPage(page + 1)}>Older sessions</button>
        </div>
      )}
    </section>
  )
}

function TimerFace({ mode, planned, elapsed, remaining }) {
  const stopwatch = mode === 'stopwatch'
  const progress = !stopwatch && planned > 0 ? Math.min(100, elapsed / planned * 100) : 0
  return (
    <div className="focus-clock">
      <svg className="focus-ring" viewBox="0 0 240 240" aria-hidden="true">
        <circle className="focus-ring-track" cx="120" cy="120" r="110" />
        {!stopwatch && <circle className="focus-ring-progress" cx="120" cy="120" r="110" pathLength="100"
          strokeDasharray="100" strokeDashoffset={100 - progress} opacity={progress > 0 ? 1 : 0}
          transform="rotate(-90 120 120)" />}
      </svg>
      <div className="focus-clock-face">
        <p className="focus-countdown" role="timer" aria-label={stopwatch ? 'Elapsed focus time' : 'Time remaining'}>
          {stopwatch ? formatElapsed(elapsed) : formatCountdown(remaining)}
        </p>
        <p className="focus-elapsed">
          {stopwatch ? 'Elapsed focus time'
            : <>{isFocusMode(mode) ? 'Elapsed focus' : 'Elapsed break'} <strong>{formatElapsed(elapsed)}</strong></>}
        </p>
      </div>
    </div>
  )
}

export default function FocusTimer() {
  const focus = useFocus()
  const { state, history, change, enableSound, storageError, syncStatus } = focus
  const { active, lastSession } = state
  const taskStore = useTasks()
  const [mode, setMode] = useState(active?.mode ?? 'focus')
  const [minutes, setMinutes] = useState(String(active?.plannedMinutes ?? timerModes.focus.minutes))
  const [taskId, setTaskId] = useState(active?.taskId ?? '')
  const [now, setNow] = useState(Date.now)
  const [actionError, setActionError] = useState('')
  const [taskNotice, setTaskNotice] = useState('')
  const availableTasks = taskStore.tasks?.filter((task) => task.status !== 'Completed') ?? []
  const associatedTask = availableTasks.find((task) => task.task_id === lastSession?.task_id)
  const selectedTask = availableTasks.find((task) => task.task_id === taskId)
  const canCompleteTask = Boolean(associatedTask && lastSession.actual_focused_ms > 0 && !active)
  const currentMode = active?.mode ?? mode
  const stopwatch = currentMode === 'stopwatch'
  const duration = Number(minutes)
  const validDuration = Number.isInteger(duration) && duration >= 1 && duration <= 240
  const canStart = (stopwatch || validDuration)
    && (!isFocusMode(mode) || !taskId || Boolean(selectedTask))
  const planned = stopwatch ? 0 : (active?.plannedMinutes ?? (validDuration ? duration : 0)) * 60_000
  const elapsed = active ? activeTime(active, now) : 0
  const remaining = !stopwatch && active ? remainingTime(active, now) : planned
  const pendingStreak = state.queue.reduce((count, session) => {
    if (session.status !== 'completed') return count
    if (session.mode === 'long_break') return 0
    return session.mode === 'focus' ? count + 1 : count
  }, history?.focus_since_long_break ?? 0)

  useEffect(() => {
    if (!active || active.runningSince === null) return
    const tick = () => setNow(Date.now())
    tick()
    const id = setInterval(tick, 250)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [active])

  function chooseMode(value) {
    setMode(value)
    setMinutes(String(timerModes[value].minutes ?? ''))
    setActionError('')
  }

  async function start(event) {
    event.preventDefault()
    if (!canStart) {
      setActionError(stopwatch ? 'Choose an available task or select No task.'
        : 'Choose a duration from 1 to 240 minutes and an available task, if desired.')
      return
    }
    setActionError('')
    setTaskNotice('')
    if (state.sound) enableSound()
    setNow(Date.now())
    const started = await change({
      type: 'start', id: crypto.randomUUID(), mode, minutes: stopwatch ? null : duration,
      task: isFocusMode(mode) ? selectedTask : null,
    })
    if (!started) setActionError('Could not start. Check for an active timer in another tab.')
  }

  function control(type) {
    setNow(Date.now())
    if (type === 'resume' && state.sound) enableSound()
    void change({ type, id: active.id })
  }

  async function completeTask() {
    setTaskNotice('')
    if (await taskStore.change('PATCH', associatedTask.task_id, { status: 'Completed' })) {
      setTaskId('')
      setTaskNotice('Associated task completed.')
    } else {
      setTaskNotice('The task could not be completed. Check the local API and try again.')
    }
  }

  return (
    <>
      <header className="page-header"><h1>Focus Timer</h1></header>
      {storageError && <p className="stale-note" role="alert">{storageError}</p>}
      {syncStatus === 'offline' && <p className="stale-note" role="status">Backend offline. Saved timer records will retry automatically.</p>}
      {syncStatus === 'error' && <p className="stale-note" role="alert">A timer record could not sync. It is still saved in this browser and will be retried.</p>}
      <div className="focus-layout">
        <section className="surface chart-card focus-timer" aria-label="Pomodoro timer">
          <div className="task-views focus-modes" role="group" aria-label="Timer mode">
            {Object.entries(timerModes).map(([value, config]) => (
              <button key={value} type="button" disabled={Boolean(active)}
                aria-pressed={(active?.mode ?? mode) === value} onClick={() => chooseMode(value)}>{config.label}</button>
            ))}
          </div>
          <TimerFace mode={currentMode} planned={planned} elapsed={stopwatch ? elapsed : Math.min(elapsed, planned)} remaining={remaining} />
          {active ? (
            <>
              <p role="status">{active.runningSince === null ? 'Paused' : 'Running'}{active.taskTitle && ` · ${active.taskTitle}`}</p>
              <div className="task-actions">
                {active.runningSince === null
                  ? <button type="button" className="task-primary" onClick={() => control('resume')}>Resume</button>
                  : <button type="button" className="task-primary" onClick={() => control('pause')}>Pause</button>}
                <button type="button" onClick={() => control('end')}>End session</button>
                <button type="button" onClick={() => {
                  if (window.confirm('Reset the timer and discard this attempt?')) control('reset')
                }}>Reset</button>
              </div>
            </>
          ) : (
            <form className="task-form focus-controls" onSubmit={start}>
              {!stopwatch && <label>Duration (minutes)<input type="number" min="1" max="240" step="1" required value={minutes}
                onChange={(event) => setMinutes(event.target.value)} /></label>}
              {isFocusMode(mode) && (
                <>
                  <label>Associated task<select value={taskId} onChange={(event) => setTaskId(event.target.value)}>
                    <option value="">No task</option>
                    {taskId && !selectedTask && <option value={taskId}>Task unavailable</option>}
                    {availableTasks.map((task) => <option key={task.task_id} value={task.task_id}>{task.title}</option>)}
                  </select></label>
                  {taskStore.connection === 'loading' && <p className="muted" role="status">Loading available tasks</p>}
                  {['error', 'offline'].includes(taskStore.connection) &&
                    <p className="muted" role="status">Tasks unavailable. You can start without a task.</p>}
                  {selectedTask && history && <p className="muted">
                    Saved focus time for this task: {formatDuration((history.task_focus_ms[selectedTask.task_id] ?? 0) / 1000)}
                  </p>}
                </>
              )}
              <div className="task-actions">
                <button className="task-primary" type="submit">Start</button>
                <button type="button" onClick={() => chooseMode(mode)}>Reset</button>
              </div>
            </form>
          )}
          {!stopwatch && <label className="focus-sound">
            <input type="checkbox" checked={state.sound} onChange={(event) => {
              if (event.target.checked) enableSound()
              void change({ type: 'sound', enabled: event.target.checked })
            }} /> Play sound when the timer finishes
          </label>}
          {actionError && <p className="analytics-error" role="alert">{actionError}</p>}
          {!active && lastSession && <p role="status">{lastSession.mode === 'stopwatch' ? 'Stopwatch stopped.'
            : lastSession.status === 'completed' ? 'Timer finished.' : 'Session ended.'}</p>}
          {!active && pendingStreak >= 4 && (
            <div className="task-actions">
              <p>Four focus sessions completed. Consider taking a long break.</p>
              <button type="button" onClick={() => chooseMode('long_break')}>Set up long break</button>
            </div>
          )}
          {canCompleteTask && (
            <div className="task-actions">
              <button type="button" onClick={completeTask} disabled={taskStore.saving || taskStore.refreshing || taskStore.connection === 'offline'}>
                Complete task: {associatedTask.title}
              </button>
            </div>
          )}
          {taskNotice && <p role="status">{taskNotice}</p>}
        </section>
        <div className="focus-side">
          <FocusSummary />
          <form className="surface chart-card task-form focus-goal" aria-label="Daily focus goal" key={state.goal}
            onSubmit={(event) => {
              event.preventDefault()
              const goal = Number(new FormData(event.currentTarget).get('goal'))
              if (Number.isInteger(goal) && goal >= 1 && goal <= 1440) void change({ type: 'goal', minutes: goal })
            }}>
            <label>Daily focus goal (minutes)<input name="goal" type="number" min="1" max="1440" step="1" required
              defaultValue={state.goal} /></label>
            <div className="task-actions"><button type="submit">Save goal</button></div>
          </form>
        </div>
      </div>
      <History />
    </>
  )
}
