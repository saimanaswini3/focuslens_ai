import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.jsx'

const history = {
  total_active_seconds: 120,
  applications: [
    { app_name: 'notepad.exe', duration_seconds: 90, session_count: 1 },
    { app_name: 'chrome.exe', duration_seconds: 30, session_count: 3 },
    { app_name: 'terminal & tools.exe', duration_seconds: 0, session_count: 2 },
  ],
}

const summaryUrl = '/api/analytics/apps?start_date=2026-12-11&end_date=2026-12-11'
const response = (body) => ({ ok: true, json: async () => body })

function openAppUsage(fetch) {
  vi.stubGlobal('fetch', fetch)
  render(<MemoryRouter initialEntries={['/app-usage']}><App /></MemoryRouter>)
}

function rows() {
  return within(screen.getByRole('region', { name: 'Recorded applications' })).getAllByRole('button')
}

function change(label, value) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

describe('app usage', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 11, 12))
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('shows server durations, shares and counts, and searches and sorts locally', async () => {
    const fetch = vi.fn().mockResolvedValue(response(history))
    await act(async () => { openAppUsage(fetch) })
    expect(screen.getByRole('heading', { name: 'App Usage', level: 1 })).toBeTruthy()
    expect(fetch.mock.calls[0][0]).toBe(summaryUrl)
    const [notepad, chrome] = rows()
    expect(notepad.textContent).toMatch(/Notepad.*1m 30s.*75%.*1Session/)
    expect(chrome.textContent).toMatch(/Google Chrome.*30s.*25%.*3Sessions/)
    change('Sort by', 'name')
    expect(rows()[0].textContent).toContain('Google Chrome')
    expect(rows()[1].textContent).toContain('Notepad')
    change('Sort by', 'sessions')
    expect(rows()[0].textContent).toContain('Google Chrome')
    expect(rows()[1].textContent).toContain('terminal & tools.exe')
    change('Sort by', 'duration')
    expect(rows()[0].textContent).toContain('Notepad')
    change('Search applications', 'CHROME.EXE')
    expect(rows()).toHaveLength(1)
    expect(rows()[0].textContent).toContain('25%')
    change('Search applications', 'no match')
    expect(screen.getByText('No applications match your search.')).toBeTruthy()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('changes all date presets and validates custom ranges before sending them', () => {
    const fetch = vi.fn(() => new Promise(() => {}))
    openAppUsage(fetch)
    expect(screen.getByText('Loading applications')).toBeTruthy()
    change('Date range', 'yesterday')
    change('Date range', 'week')
    change('Date range', 'month')
    change('Date range', 'custom')
    change('Start date', '2026-12-12')
    fireEvent.click(screen.getByRole('button', { name: 'Apply dates' }))
    expect(screen.getByRole('alert').textContent).toMatch(/on or after/)
    change('Start date', '2026-12-01')
    fireEvent.click(screen.getByRole('button', { name: 'Apply dates' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      summaryUrl,
      '/api/analytics/apps?start_date=2026-12-10&end_date=2026-12-10',
      '/api/analytics/apps?start_date=2026-12-05&end_date=2026-12-11',
      '/api/analytics/apps?start_date=2026-11-12&end_date=2026-12-11',
      '/api/analytics/apps?start_date=2026-12-01&end_date=2026-12-11',
    ])
  })

  it('loads and closes details for the selected app, including zero days and recent sessions', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response(history))
      .mockResolvedValueOnce(response({
        app_name: 'terminal & tools.exe',
        daily_usage: [{ date: '2026-12-11', duration_seconds: 0 }],
        recent_sessions: [{
          session_id: 'covered', start_time: '2026-12-11T10:00:00Z',
          end_time: '2026-12-11T10:00:30Z', active_seconds: 0,
        }],
      }))
    await act(async () => { openAppUsage(fetch) })
    await act(async () => { fireEvent.click(rows()[2]) })
    expect(fetch.mock.calls[1][0]).toBe(
      '/api/analytics/app?start_date=2026-12-11&end_date=2026-12-11&app_name=terminal+%26+tools.exe',
    )
    const detail = screen.getByRole('region', { name: /terminal & tools details/i })
    expect(within(detail).getByText('0s active')).toBeTruthy()
    await act(async () => { await vi.dynamicImportSettled() })
    expect(within(detail).getByText('2026-12-11, 0s')).toBeTruthy()
    fireEvent.click(within(detail).getByRole('button', { name: 'Close application details' }))
    expect(screen.queryByRole('region', { name: /terminal & tools details/i })).toBeNull()
  }, 10_000)

  it('recovers from offline to an empty day and handles API date rejection', async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(response({ total_active_seconds: 0, applications: [] }))
      .mockResolvedValueOnce({ ok: false, status: 422 })
    await act(async () => { openAppUsage(fetch) })
    expect(screen.getByText('Backend offline')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(screen.getByText('No usage recorded for these dates.')).toBeTruthy()
    await act(async () => { change('Date range', 'yesterday') })
    expect(screen.getByRole('alert').textContent).toMatch(/rejected this date range/)
  })
})
