import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.jsx'

const app = { app_name: 'notepad.exe', duration_seconds: 90 }
const history = {
  start_date: '2026-12-11',
  end_date: '2026-12-11',
  total_active_seconds: 90,
  daily_average_seconds: 90,
  most_used_application: app,
  applications: [app],
  daily_usage: [{ date: '2026-12-11', total_active_seconds: 90, applications: [app] }],
}

function showAnalytics(fetch) {
  vi.stubGlobal('fetch', fetch)
  render(<MemoryRouter initialEntries={['/analytics']}><App /></MemoryRouter>)
}

function choose(value) {
  fireEvent.change(screen.getByLabelText('Date range'), { target: { value } })
}

function changeDate(label, value) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

describe('historical analytics', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 11, 12))
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('requests inclusive local calendar dates for all four presets', () => {
    const fetch = vi.fn(() => new Promise(() => {}))
    showAnalytics(fetch)
    expect(screen.getByText('Loading usage')).toBeTruthy()
    choose('yesterday')
    choose('week')
    choose('month')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/analytics/daily?date=2026-12-11',
      '/api/analytics/daily?date=2026-12-10',
      '/api/analytics/range?start_date=2026-12-05&end_date=2026-12-11',
      '/api/analytics/range?start_date=2026-11-12&end_date=2026-12-11',
    ])
  })

  it('applies custom dates and blocks missing, reversed and oversized ranges', () => {
    const fetch = vi.fn(() => new Promise(() => {}))
    showAnalytics(fetch)
    choose('custom')
    const apply = screen.getByRole('button', { name: 'Apply dates' })
    changeDate('Start date', '')
    fireEvent.click(apply)
    expect(screen.getByRole('alert').textContent).toMatch(/valid start and end date/)
    changeDate('Start date', '2026-12-20')
    fireEvent.click(apply)
    expect(screen.getByRole('alert').textContent).toMatch(/on or after/)
    changeDate('Start date', '2025-01-01')
    fireEvent.click(apply)
    expect(screen.getByRole('alert').textContent).toMatch(/at most 366 days/)
    expect(fetch).toHaveBeenCalledTimes(1)
    changeDate('Start date', '2026-12-01')
    fireEvent.click(apply)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(fetch.mock.calls[1][0]).toBe('/api/analytics/range?start_date=2026-12-01&end_date=2026-12-11')
  })

  it('shows an invalid-date state when the API rejects a range', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: false, status: 422 })
    await act(async () => { showAnalytics(fetch) })
    expect(screen.getByRole('alert').textContent).toMatch(/rejected this date range/)
    expect(screen.queryByText('Backend offline')).toBeNull()
  })

  it('displays returned metrics and recovers from an offline request', async () => {
    const emptyHistory = {
      ...history, total_active_seconds: 0, daily_average_seconds: 0,
      applications: [], most_used_application: null,
      daily_usage: [{ date: '2026-12-11', total_active_seconds: 0, applications: [] }],
    }
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce({ ok: true, json: async () => history })
      .mockResolvedValueOnce({ ok: true, json: async () => emptyHistory })
    await act(async () => { showAnalytics(fetch) })
    expect(screen.getByText('Backend offline')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    const metrics = within(screen.getByRole('region', { name: 'Historical usage summary' }))
    expect(metrics.getAllByText('1m 30s')).toHaveLength(2)
    expect(metrics.getByText('Notepad')).toBeTruthy()
    await act(async () => { await vi.dynamicImportSettled() })
    expect(screen.getByText('2026-12-11, 1m 30s')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Usage breakdown' })).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(screen.getByText('No usage recorded for these dates.')).toBeTruthy()
    expect(screen.getByText('2026-12-11, 0s')).toBeTruthy()
  }, 10_000)
})
