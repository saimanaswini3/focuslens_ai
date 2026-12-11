export const FOCUS_STORAGE_KEY = 'focuslens.focus.v1'
export const timerModes = {
  focus: { label: 'Focus', minutes: 25 },
  short_break: { label: 'Short break', minutes: 5 },
  long_break: { label: 'Long break', minutes: 15 },
  stopwatch: { label: 'Stopwatch', minutes: null },
}

const emptyState = { active: null, queue: [], lastSession: null, goal: 120, sound: false }

export function readFocusState() {
  const raw = localStorage.getItem(FOCUS_STORAGE_KEY)
  if (!raw) return emptyState
  const state = JSON.parse(raw)
  if (!Array.isArray(state.queue) || !Number.isInteger(state.goal) || typeof state.sound !== 'boolean') {
    throw new Error('Invalid saved timer state')
  }
  return state
}

export function isFocusMode(mode) {
  return mode === 'focus' || mode === 'stopwatch'
}

export function activeTime(timer, now) {
  return timer.elapsed + (timer.runningSince === null ? 0 : Math.max(0, now - timer.runningSince))
}

export function remainingTime(timer, now) {
  if (timer.mode === 'stopwatch') return Infinity
  return Math.max(0, timer.plannedMinutes * 60_000 - activeTime(timer, now))
}

function closeInterval(timer, end) {
  if (timer.runningSince === null || end <= timer.runningSince) return timer.intervals
  return [...timer.intervals, [timer.runningSince, end]]
}

function finish(state, end, status) {
  const timer = state.active
  const intervals = closeInterval(timer, end)
  const session = {
    session_id: timer.id,
    task_id: timer.taskId,
    task_title: timer.taskTitle,
    start_time: new Date(timer.startedAt).toISOString(),
    end_time: new Date(end).toISOString(),
    planned_minutes: timer.plannedMinutes,
    actual_focused_ms: isFocusMode(timer.mode)
      ? intervals.reduce((total, [start, finish]) => total + finish - start, 0) : 0,
    mode: timer.mode,
    status,
    active_intervals: intervals.map(([start, finish]) => ({
      start_time: new Date(start).toISOString(), end_time: new Date(finish).toISOString(),
    })),
  }
  return { ...state, active: null, lastSession: session, queue: [...state.queue, session] }
}

export function transition(state, action, now) {
  const timer = state.active
  if (action.type === 'ack') {
    return { ...state, queue: state.queue.filter((session) => session.session_id !== action.id) }
  }
  if (action.type === 'goal') return { ...state, goal: action.minutes }
  if (action.type === 'sound') return { ...state, sound: action.enabled }

  if (timer && timer.runningSince !== null && remainingTime(timer, now) === 0) {
    const deadline = timer.runningSince + remainingTime({ ...timer, runningSince: null }, now)
    return finish(state, deadline, 'completed')
  }

  if (action.type === 'start' && !timer) {
    return {
      ...state,
      active: {
        id: action.id, taskId: action.task?.task_id ?? null, taskTitle: action.task?.title ?? null,
        mode: action.mode, plannedMinutes: action.minutes, startedAt: now,
        runningSince: now, elapsed: 0, intervals: [],
      },
    }
  }
  if (!timer || action.id !== timer.id) return state
  // Keep interval boundaries ordered if the operating system clock moves backward.
  const time = Math.max(now, timer.startedAt, timer.runningSince ?? 0, timer.intervals.at(-1)?.[1] ?? 0)
  switch (action.type) {
    case 'pause':
      return timer.runningSince === null ? state : {
        ...state, active: { ...timer, elapsed: activeTime(timer, time), runningSince: null, intervals: closeInterval(timer, time) },
      }
    case 'resume':
      return timer.runningSince === null ? { ...state, active: { ...timer, runningSince: time } } : state
    case 'end':
      return finish(state, time, timer.mode === 'stopwatch' ? 'completed' : 'ended')
    case 'reset':
      return { ...state, active: null }
    default:
      return state
  }
}

export function formatCountdown(milliseconds) {
  return formatClock(Math.ceil(milliseconds / 1000))
}

export function formatElapsed(milliseconds) {
  return formatClock(Math.floor(milliseconds / 1000))
}

function formatClock(seconds) {
  const hours = Math.floor(seconds / 3600)
  const minutes = hours ? Math.floor(seconds / 60) % 60 : Math.floor(seconds / 60)
  const tail = `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
  return hours ? `${hours}:${tail}` : tail
}
