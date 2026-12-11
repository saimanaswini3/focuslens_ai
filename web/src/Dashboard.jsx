import { lazy, Suspense } from 'react'
import { CalendarDays, Clock3, LayoutGrid, Monitor, RefreshCw, Trophy, Wifi, WifiOff } from 'lucide-react'
import FocusSummary from './FocusSummary.jsx'
import { useTodayUsage } from './useTodayUsage.js'
import { formatDuration } from './usage.js'

const UsageCharts = lazy(() => import('./UsageCharts.jsx'))

const statusLabels = {
  loading: 'Connecting to backend',
  online: 'Backend connected',
  offline: 'Backend offline',
}

export function Metric({ icon: Icon, label, value, note, tone }) {
  return (
    <article className="surface metric">
      <span className={`tile ${tone}`}><Icon size={21} aria-hidden="true" /></span>
      <h2 className="metric-label">{label}</h2>
      <p className="metric-value">{value}</p>
      {note && <p className="metric-note">{note}</p>}
    </article>
  )
}

function UsageMessage({ status }) {
  const Icon = status === 'offline' ? WifiOff : status === 'loading' ? Clock3 : Monitor
  const content = {
    offline: ['Usage data is unavailable', 'Start the local API. The dashboard will reconnect automatically.'],
    loading: ['Loading today’s usage', 'Fetching data from the local API.'],
    online: ['No usage recorded', 'Completed sessions will appear here when the tracker is running with sharing enabled.'],
  }[status]
  return (
    <section className="surface usage-message" aria-label="Application usage">
      <span className="tile"><Icon size={24} aria-hidden="true" /></span>
      <h2>{content[0]}</h2>
      <p className="muted max-w-sm">{content[1]}</p>
    </section>
  )
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
})

export default function Dashboard() {
  const { status, usage } = useTodayUsage()
  const top = usage?.apps[0]
  const StatusIcon = status === 'offline' ? WifiOff : Wifi
  const hasUsage = Boolean(usage?.apps.length)

  return (
    <>
      <header className="page-header">
        <div>
          <h1>Dashboard</h1>
          <p className="date-line">
            <CalendarDays size={17} aria-hidden="true" />
            {usage ? <time dateTime={usage.date}>{dateFormat.format(new Date(usage.date))}</time> : 'Today'}
          </p>
        </div>
        <div className={`connection ${status}`} role="status">
          <StatusIcon size={16} aria-hidden="true" />
          {statusLabels[status]}
        </div>
      </header>
      {status === 'offline' && usage && (
        <p className="stale-note" role="status">Showing the last available usage snapshot. Reconnecting automatically.</p>
      )}
      <section className="metric-grid" aria-label="Usage summary" aria-busy={status === 'loading'}>
        <Metric icon={Clock3} label="Active screen time" value={usage ? formatDuration(usage.total) : '—'}
          note={usage ? 'Tracked time for the day' : undefined} />
        <Metric icon={LayoutGrid} label="Applications used" value={usage?.apps.length ?? '—'} tone="blue" />
        <Metric icon={Trophy} label="Most-used application" value={top?.name ?? '—'}
          note={top ? formatDuration(top.seconds) : undefined} tone="peach" />
      </section>
      <div className="section-heading">
        <h2>Application activity</h2>
        <span className="refresh-note"><RefreshCw size={15} aria-hidden="true" /> Refreshes every 10s</span>
      </div>
      {hasUsage ? (
        <Suspense fallback={<section className="surface usage-message" role="status">Loading charts</section>}>
          <UsageCharts usage={usage} />
        </Suspense>
      ) : <UsageMessage status={usage ? 'online' : status} />}
      <div className="mt-5"><FocusSummary dashboard /></div>
    </>
  )
}
