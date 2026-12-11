import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  AppWindow, CodeXml, FileText, Globe, Monitor, Terminal, Wifi, WifiOff, X,
} from 'lucide-react'
import DateRangePage from './DateRangePage.jsx'
import { useUsage } from './useTodayUsage.js'
import { appLabel, formatDuration, parseUsage } from './usage.js'

const UsageCharts = lazy(() => import('./UsageCharts.jsx'))
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 })
const labelOrder = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
const appIcons = new Map([
  ['chrome', Globe], ['msedge', Globe], ['firefox', Globe],
  ['code', CodeXml], ['code-insiders', CodeXml], ['devenv', CodeXml],
  ['notepad', FileText], ['notepad++', FileText], ['winword', FileText],
  ['powershell', Terminal], ['pwsh', Terminal], ['windowsterminal', Terminal],
  ['explorer', Monitor],
])
const sortOrders = {
  duration: (a, b) => b.seconds - a.seconds,
  name: (a, b) => labelOrder.compare(a.name, b.name),
  sessions: (a, b) => b.count - a.count,
}

function parseApps(data) {
  // The list uses the same application shape as the dashboard, plus session counts.
  const { total_active_seconds: total, applications } = data
  if (!Number.isFinite(total) || total < 0 || !Array.isArray(applications)
    || !applications.every((app) => app && typeof app.app_name === 'string' && app.app_name.trim()
      && Number.isFinite(app.duration_seconds) && app.duration_seconds >= 0
      && Number.isSafeInteger(app.session_count) && app.session_count > 0)) {
    throw new Error('Unexpected application usage response')
  }
  return {
    total,
    apps: applications.map(({ app_name, duration_seconds, session_count }) => ({
      id: app_name, name: appLabel(app_name), seconds: duration_seconds, count: session_count,
    })),
  }
}

function parseDetail(data) {
  if (!Array.isArray(data.daily_usage) || !data.daily_usage.length || !Array.isArray(data.recent_sessions)) {
    throw new Error('Unexpected application detail response')
  }
  const days = data.daily_usage.map(({ date, duration_seconds }) =>
    parseUsage({ date, total_active_seconds: duration_seconds, applications: [] }))
  const sessions = data.recent_sessions
  if (!sessions.every((session) => session && typeof session.session_id === 'string'
    && Number.isFinite(Date.parse(session.start_time)) && Number.isFinite(Date.parse(session.end_time))
    && Number.isFinite(session.active_seconds) && session.active_seconds >= 0)) {
    throw new Error('Unexpected session data')
  }
  return { days, sessions }
}

function UsageStatus({ status, usage, detail = false }) {
  const Icon = status === 'offline' ? WifiOff : Wifi
  if (status === 'invalid') {
    return <p className="surface usage-message" role="alert">The local API rejected this date range. Choose different dates.</p>
  }
  const labels = detail
    ? { loading: 'Loading application details', online: 'Application details updated', offline: 'Application details offline' }
    : { loading: 'Loading applications', online: 'Backend connected', offline: 'Backend offline' }
  if (detail && status === 'online') return null

  return (
    <>
      <p className={`connection ${status} mb-3`} role="status"><Icon size={16} aria-hidden="true" />{labels[status]}</p>
      {status === 'offline' && (
        <p className="stale-note" role="status">
          {usage ? 'Showing the last available snapshot. Reconnecting automatically.'
            : 'Start the local API to load usage. Reconnecting automatically.'}
        </p>
      )}
    </>
  )
}

function AppDetails({ app, endpoint, trigger, onClose }) {
  const { status, usage } = useUsage(endpoint, parseDetail, true)
  const heading = useRef(null)

  useEffect(() => {
    if (trigger.current) heading.current?.focus()
  }, [trigger])
  return (
    <section className="min-w-0" aria-label={`${app.name} details`} aria-busy={status === 'loading'}>
      <div className="flex items-start justify-between gap-2 mb-3">
        <h2 className="break-words min-w-0" tabIndex={-1} ref={heading}>{app.name}</h2>
        <button type="button" className="tile app-usage-button" aria-label="Close application details" onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <UsageStatus status={status} usage={usage} detail />
      {usage && (
        <>
          <Suspense fallback={<p className="surface usage-message" role="status">Loading daily history</p>}>
            <UsageCharts usage={{ days: usage.days, apps: [] }} />
          </Suspense>
          <section className="surface chart-card">
            <h3>Recent sessions</h3>
            {usage.sessions.length === 0 ? <p className="muted chart-caption">No sessions recorded for these dates.</p> : (
              <>
                <p className="muted chart-caption">Up to 20 sessions. Times and active duration are limited to the selected dates.</p>
                <ul className="app-usage-sessions">
                  {usage.sessions.map((session) => (
                    <li key={session.session_id}>
                      <div>
                        <time dateTime={session.start_time}>{dateTime.format(new Date(session.start_time))}</time>
                        {' to '}
                        <time dateTime={session.end_time}>{dateTime.format(new Date(session.end_time))}</time>
                      </div>
                      <strong>{formatDuration(session.active_seconds)} active</strong>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        </>
      )}
    </section>
  )
}

function AppResults({ query, search, sort, selected, setSelected }) {
  const trigger = useRef(null)
  const endpoint = `/api/analytics/apps?${query}`
  const { status, usage } = useUsage(endpoint, parseApps, true)
  const searchText = search.trim().toLowerCase()
  const apps = usage?.apps.filter((app) =>
    app.name.toLowerCase().includes(searchText) || app.id.toLowerCase().includes(searchText))
    .sort((a, b) => sortOrders[sort](a, b) || labelOrder.compare(a.name, b.name) || a.id.localeCompare(b.id))
  const app = usage?.apps.find(({ id }) => id === selected)
  const detailEndpoint = app && `/api/analytics/app?${query}&${new URLSearchParams({ app_name: app.id })}`

  return (
    <>
      <UsageStatus status={status} usage={usage} />
      {apps && (
        <div className={app ? 'app-usage-grid has-details' : 'app-usage-grid'}>
          <section className="surface chart-card" aria-label="Recorded applications">
            {apps.length === 0 ? (
              <p className="usage-message">{usage.apps.length ? 'No applications match your search.' : 'No usage recorded for these dates.'}</p>
            ) : (
              <ul className="app-usage-list">
                {apps.map((item) => {
                  const Icon = appIcons.get(item.id.replace(/\.exe$/i, '').toLowerCase()) ?? AppWindow
                  return (
                    <li key={item.id}>
                      <button type="button" className="app-usage-row" aria-pressed={selected === item.id}
                        onClick={(event) => {
                          trigger.current = event.currentTarget
                          setSelected(item.id === selected ? null : item.id)
                        }}>
                        <span className="tile"><Icon size={19} aria-hidden="true" /></span>
                        <span className="app-usage-name"><strong>{item.name}</strong><small>{item.id}</small></span>
                        <span className="app-usage-stats">
                          <span><strong>{formatDuration(item.seconds)}</strong><small>Active time</small></span>
                          <span><strong>{percentage.format(usage.total ? item.seconds / usage.total : 0)}</strong><small>Share</small></span>
                          <span><strong>{item.count}</strong><small>{item.count === 1 ? 'Session' : 'Sessions'}</small></span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
          {app && (
            <AppDetails key={detailEndpoint} app={app} endpoint={detailEndpoint} trigger={trigger} onClose={() => {
              setSelected(null)
              trigger.current?.focus()
            }} />
          )}
        </div>
      )}
    </>
  )
}

export default function AppUsage() {
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('duration')
  const [selected, setSelected] = useState(null)
  return (
    <DateRangePage title="App Usage">
      {({ start, end }) => {
        const query = new URLSearchParams({ start_date: start, end_date: end }).toString()
        return (
          <>
            <div className="surface analytics-filters">
              <label>Search applications<input type="search" value={search}
                onChange={(event) => setSearch(event.target.value)} /></label>
              <label>Sort by
                <select value={sort} onChange={(event) => setSort(event.target.value)}>
                  <option value="duration">Usage duration</option>
                  <option value="name">Application name</option>
                  <option value="sessions">Session count</option>
                </select>
              </label>
            </div>
            <AppResults key={query} query={query} search={search} sort={sort}
              selected={selected} setSelected={setSelected} />
          </>
        )
      }}
    </DateRangePage>
  )
}
