import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.jsx'
import { FOCUS_STORAGE_KEY, readFocusState } from './focusTimer.js'

const task = {
  task_id: '41c565a0-51dd-4023-babb-95d45c18c05f', title: 'Write outline', status: 'Pending',
}
const completedTask = { task_id: 'done', title: 'Completed task', status: 'Completed' }
const response = (data) => ({ ok: true, json: async () => data })
const history = {
  today_focus_ms: 0, today_completed_focus: 0, focus_since_long_break: 0,
  task_focus_ms: {}, sessions: [], has_more: false,
}

function setupFetch({ streak = 0, offline = false } = {}) {
  const sessions = new Map()
  const calls = vi.fn(async (url, options) => {
    if (url.startsWith('/api/focus/history')) return response({ ...history,
      focus_since_long_break: streak, sessions: [...sessions.values()] })
    if (url.startsWith('/api/focus/sessions/')) {
      if (offline) return { ok: false, status: 503 }
      const session = JSON.parse(options.body)
      sessions.set(session.session_id, session)
      return response(session)
    }
    if (url === '/api/tasks') return response([task, completedTask])
    if (url.startsWith('/api/tasks/')) return response({ ...task, status: 'Completed' })
    if (url === '/api/analytics/today') return response({ date: '2026-12-11', total_active_seconds: 0, applications: [] })
    throw new Error(`Unexpected URL ${url}`)
  })
  vi.stubGlobal('fetch', calls)
  return { sessions, calls }
}

function renderTimer() {
  return render(<MemoryRouter initialEntries={['/focus-timer']}><App /></MemoryRouter>)
}

function button(name, region = screen) {
  return region.getByRole('button', { name, exact: true })
}

async function click(name, region = screen) {
  await act(async () => { fireEvent.click(button(name, region)) })
}

const timerText = (region = screen) => region.getByRole('timer').textContent

describe('focus timer', () => {
  let locksDescriptor

  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 11, 12))
    let previous = Promise.resolve()
    locksDescriptor = Object.getOwnPropertyDescriptor(navigator, 'locks')
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request: (_name, callback) => {
        const next = previous.then(callback)
        previous = next.catch(() => {})
        return next
      },
    } })
  })

  afterEach(() => {
    cleanup()
    if (locksDescriptor) Object.defineProperty(navigator, 'locks', locksDescriptor)
    else delete navigator.locks
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    localStorage.clear()
  })

  it('uses timestamps across navigation and reload and saves only unpaused focus time', async () => {
    const { sessions, calls } = setupFetch()
    let rendered
    await act(async () => { rendered = renderTimer() })
    expect(timerText()).toBe('25:00')
    await click('Short break')
    expect(timerText()).toBe('05:00')
    await click('Long break')
    expect(timerText()).toBe('15:00')
    await click('Focus')
    const select = screen.getByLabelText('Associated task')
    expect(within(select).queryByText('Completed task')).toBeNull()
    fireEvent.change(select, { target: { value: task.task_id } })
    fireEvent.change(screen.getByLabelText('Duration (minutes)'), { target: { value: '1' } })
    await click('Start')
    const start = Date.now()
    vi.setSystemTime(start + 10_000)
    await click('Pause')
    expect(timerText()).toBe('00:50')
    vi.setSystemTime(start + 60_000)
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Dashboard' })) })
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Focus Timer' })) })
    expect(timerText()).toBe('00:50')
    rendered.unmount()
    await act(async () => { rendered = renderTimer() })
    expect(timerText()).toBe('00:50')
    await click('Resume')
    vi.setSystemTime(start + 135_000)
    await act(async () => { fireEvent(document, new Event('visibilitychange')) })
    expect(screen.getByText('Timer finished.')).toBeTruthy()
    expect(sessions.size).toBe(1)
    const session = [...sessions.values()][0]
    expect(session).toMatchObject({
      task_id: task.task_id, task_title: task.title, actual_focused_ms: 60_000, status: 'completed',
      end_time: new Date(start + 110_000).toISOString(),
    })
    expect(session.active_intervals).toHaveLength(2)
    await click('Complete task: Write outline')
    const patch = calls.mock.calls.find(([url]) => url === `/api/tasks/${task.task_id}`)
    expect(JSON.parse(patch[1].body)).toEqual({ status: 'Completed' })
  })

  it('fills the countdown ring from elapsed focus time and holds both while paused', async () => {
    setupFetch()
    let rendered
    await act(async () => { rendered = renderTimer() })
    const ring = rendered.container.querySelector('svg.focus-ring')
    const arc = ring.querySelector('.focus-ring-progress')
    const elapsed = rendered.container.querySelector('.focus-elapsed')
    expect(ring.tagName).toBe('svg')
    expect(arc.getAttribute('stroke-dashoffset')).toBe('100')
    expect(elapsed.textContent).toBe('Elapsed focus 00:00')
    fireEvent.change(screen.getByLabelText('Duration (minutes)'), { target: { value: '1' } })
    await click('Start')
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(timerText()).toBe('00:45')
    expect(elapsed.textContent).toBe('Elapsed focus 00:15')
    expect(arc.getAttribute('stroke-dashoffset')).toBe('75')
    await click('Pause')
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(elapsed.textContent).toBe('Elapsed focus 00:15')
    expect(arc.getAttribute('stroke-dashoffset')).toBe('75')
  })

  it('counts Stopwatch upward across a reload and saves only time spent running', async () => {
    const { sessions } = setupFetch()
    let rendered
    await act(async () => { rendered = renderTimer() })
    await click('Stopwatch')
    expect(screen.queryByLabelText('Duration (minutes)')).toBeNull()
    expect(screen.getByRole('timer', { name: 'Elapsed focus time' }).textContent).toBe('00:00')
    fireEvent.change(screen.getByLabelText('Associated task'), { target: { value: task.task_id } })
    await click('Start')
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(timerText()).toBe('00:05')
    await click('Pause')
    vi.setSystemTime(Date.now() + 30_000)
    rendered.unmount()
    await act(async () => { renderTimer() })
    expect(timerText()).toBe('00:05')
    await click('Resume')
    await act(async () => { await vi.advanceTimersByTimeAsync(7_000) })
    expect(timerText()).toBe('00:12')
    await click('End session')
    const [record] = sessions.values()
    expect(record).toMatchObject({
      mode: 'stopwatch', status: 'completed', planned_minutes: null,
      actual_focused_ms: 12_000, task_id: task.task_id,
    })
    expect(record.active_intervals).toHaveLength(2)
    expect(screen.getByText('12s focused')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Complete task: Write outline' })).toBeTruthy()
  })

  it('plays the enabled tone once when a break finishes without adding focus time', async () => {
    const { sessions } = setupFetch()
    const startTone = vi.fn()
    const oscillator = { frequency: {}, connect: vi.fn(), start: startTone, stop: vi.fn() }
    vi.stubGlobal('AudioContext', class {
      state = 'running'
      destination = {}
      currentTime = 0
      createOscillator() { return oscillator }
      createGain() { return { gain: {}, connect: vi.fn() } }
    })
    await act(async () => { renderTimer() })
    await click('Short break')
    await act(async () => { fireEvent.click(screen.getByLabelText('Play sound when the timer finishes')) })
    fireEvent.change(screen.getByLabelText('Duration (minutes)'), { target: { value: '1' } })
    await click('Start')
    vi.setSystemTime(Date.now() + 60_000)
    await act(async () => { fireEvent(document, new Event('visibilitychange')) })
    expect(startTone).toHaveBeenCalledTimes(1)
    expect([...sessions.values()][0]).toMatchObject({
      mode: 'short_break', status: 'completed', actual_focused_ms: 0,
    })
  })

  it('keeps an ended session queued offline and retries with the same ID after reload', async () => {
    const failed = setupFetch({ offline: true })
    let rendered
    await act(async () => { rendered = renderTimer() })
    await click('Start')
    vi.setSystemTime(Date.now() + 5000)
    await click('End session')
    expect(screen.getByText(/saved timer records will retry/i)).toBeTruthy()
    const [record] = readFocusState().queue
    expect(record).toMatchObject({ task_id: null, actual_focused_ms: 5000, status: 'ended' })
    expect(failed.sessions.size).toBe(0)
    rendered.unmount()
    const online = setupFetch()
    await act(async () => { renderTimer() })
    expect(online.sessions.has(record.session_id)).toBe(true)
    expect(readFocusState().queue).toEqual([])
  })

  it('coordinates simultaneous starts, resets without saving, and persists the goal', async () => {
    const { sessions } = setupFetch({ streak: 4 })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    let first
    let second
    await act(async () => { first = renderTimer(); second = renderTimer() })
    const one = within(first.container)
    const two = within(second.container)
    await act(async () => {
      fireEvent.click(button('Start', one))
      fireEvent.click(button('Start', two))
    })
    expect(readFocusState().active).toBeTruthy()
    expect(two.getByText(/could not start/i)).toBeTruthy()
    await click('Reset', one)
    expect(readFocusState().active).toBeNull()
    expect(sessions.size).toBe(0)
    await click('Set up long break', one)
    expect(timerText(one)).toBe('15:00')
    fireEvent.change(one.getByLabelText('Daily focus goal (minutes)'), { target: { value: '75' } })
    await click('Save goal', one)
    expect(JSON.parse(localStorage.getItem(FOCUS_STORAGE_KEY)).goal).toBe(75)
    first.unmount()
    second.unmount()
    await act(async () => { renderTimer() })
    expect(screen.getByLabelText('Daily focus goal (minutes)').value).toBe('75')
  })
})
