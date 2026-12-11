import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from './App.jsx'
import { appLabel, formatDuration, parseUsage } from './usage.js'

const currentUsage = {
  date: '2026-12-10',
  total_active_seconds: 3731,
  applications: [
    { app_name: 'notepad.exe', duration_seconds: 60 },
    { app_name: 'code.exe', duration_seconds: 3671 },
  ],
}

const response = (body) => ({ ok: true, json: async () => body })
const emptyUsage = { ...currentUsage, total_active_seconds: 0, applications: [] }

function showDashboard() {
  const fetch = globalThis.fetch
  vi.stubGlobal('fetch', (url, options) => url.startsWith('/api/focus/')
    ? Promise.resolve(response({
      today_focus_ms: 60_000, today_completed_focus: 1, focus_since_long_break: 1,
      sessions: [], task_focus_ms: {}, has_more: false,
    })) : fetch(url, options))
  return render(<MemoryRouter><App /></MemoryRouter>)
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('dashboard', () => {
  it('shows loading, then metrics and chart data from the analytics endpoint', async () => {
    const fetch = vi.fn().mockResolvedValue(response(currentUsage))
    vi.stubGlobal('fetch', fetch)
    showDashboard()
    expect(screen.getByText('Loading today’s usage')).toBeTruthy()
    await screen.findByText('Backend connected')
    expect(fetch).toHaveBeenCalledWith('/api/analytics/today', expect.objectContaining({ cache: 'no-store' }))
    const metrics = within(screen.getByRole('region', { name: 'Usage summary' }))
    expect(metrics.getByText('1h 2m 11s')).toBeTruthy()
    expect(metrics.getByText('2')).toBeTruthy()
    const focus = within(screen.getByRole('region', { name: 'Focus summary' }))
    expect(focus.getByText('1m')).toBeTruthy()
    expect(metrics.getByText('Visual Studio Code')).toBeTruthy()
    await act(async () => { await vi.dynamicImportSettled() })
    expect(await screen.findByRole('heading', { name: 'Time by application' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Usage breakdown' })).toBeTruthy()
    expect(screen.getByText('Notepad, 1m')).toBeTruthy()
    expect(within(screen.getByRole('list', { name: 'Usage shares' })).getByText('98%')).toBeTruthy()
  }, 10_000)

  it('shows a genuine zero-day empty state', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(emptyUsage)))
    showDashboard()
    expect(await screen.findByText('No usage recorded')).toBeTruthy()
    expect(screen.getByText('0s')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Usage breakdown' })).toBeNull()
  })

  it('shows an offline state when no data has been fetched', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502 }))
    showDashboard()
    expect(await screen.findByText('Backend offline')).toBeTruthy()
    expect(screen.getByText('Usage data is unavailable')).toBeTruthy()
    expect(screen.queryByText('0s')).toBeNull()
  })

  it('refreshes every ten seconds, labels stale data, and recovers', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn()
      .mockResolvedValueOnce(response(currentUsage))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(response(emptyUsage))
    vi.stubGlobal('fetch', fetch)
    await act(async () => { showDashboard() })
    await act(async () => { await vi.dynamicImportSettled() })
    expect(screen.getByText('Backend connected')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(9_999) })
    expect(fetch).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(screen.getByText('Backend offline')).toBeTruthy()
    expect(screen.getByText(/last available usage snapshot/)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Usage breakdown' })).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(screen.getByText('Backend connected')).toBeTruthy()
    expect(screen.getByText('No usage recorded')).toBeTruthy()
    expect(screen.queryByText(/last available usage snapshot/)).toBeNull()
  })

  it('routes the remaining secondary pages to labelled placeholders and stops polling', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn().mockResolvedValue(response(emptyUsage))
    vi.stubGlobal('fetch', fetch)
    await act(async () => { showDashboard() })
    const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }))
    for (const name of ['Settings']) {
      fireEvent.click(nav.getByRole('link', { name }))
      expect(screen.getByRole('heading', { name, level: 1 })).toBeTruthy()
      expect(screen.getByText('This page is a placeholder.')).toBeTruthy()
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('usage formatting', () => {
  it('formats Windows executable names and durations', () => {
    expect(appLabel('MSEDGE.EXE')).toBe('Microsoft Edge')
    expect(appLabel('my-customTool.exe')).toBe('My Custom Tool')
    expect(formatDuration(3661)).toBe('1h 1m 1s')
    expect(formatDuration(60)).toBe('1m')
    expect(formatDuration(0.1)).toBe('<1s')
  })

  it('sorts app rows by duration and rejects invalid statistics', () => {
    expect(parseUsage(currentUsage).apps.map((app) => app.id)).toEqual(['code.exe', 'notepad.exe'])
    expect(() => parseUsage({ ...currentUsage, total_active_seconds: '3731' })).toThrow()
  })
})
