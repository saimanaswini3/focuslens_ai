import { lazy, Suspense } from 'react'
import { CalendarDays, Clock3, Trophy, Wifi, WifiOff } from 'lucide-react'
import DateRangePage from './DateRangePage.jsx'
import { Metric } from './Dashboard.jsx'
import { useUsage } from './useTodayUsage.js'
import { appLabel, formatDuration, parseUsage } from './usage.js'

const UsageCharts = lazy(() => import('./UsageCharts.jsx'))
function parseHistory(data) {
  const usage = parseUsage({ ...data, date: data.start_date })
  if (!Number.isFinite(data.daily_average_seconds) || data.daily_average_seconds < 0
    || !Array.isArray(data.daily_usage) || !data.daily_usage.length
    || (data.most_used_application !== null && typeof data.most_used_application?.app_name !== 'string')) {
    throw new Error('Unexpected historical analytics response')
  }
  return {
    ...usage,
    days: data.daily_usage.map(parseUsage),
    average: data.daily_average_seconds,
    top: data.most_used_application ? appLabel(data.most_used_application.app_name) : null,
  }
}

function AnalyticsResults({ endpoint }) {
  const { status, usage } = useUsage(endpoint, parseHistory, true)
  const Icon = status === 'offline' ? WifiOff : Wifi

  if (status === 'invalid') return <p className="surface usage-message" role="alert">The local API rejected this date range. Choose different dates.</p>

  return (
    <>
      <p className={`connection ${status} mb-3`} role="status">
        <Icon size={16} aria-hidden="true" />
        {{ loading: 'Loading usage', online: 'Backend connected', offline: 'Backend offline' }[status]}
      </p>
      {status === 'offline' && (
        <p className="stale-note" role="status">
          {usage ? 'Showing the last available usage snapshot. Reconnecting automatically.'
            : 'Start the local API to load usage. Analytics will reconnect automatically.'}
        </p>
      )}
      <section className="metric-grid" aria-label="Historical usage summary" aria-busy={status === 'loading'}>
        <Metric icon={Clock3} label="Total screen time" value={usage ? formatDuration(usage.total) : '—'} />
        <Metric icon={CalendarDays} label="Daily average" value={usage ? formatDuration(usage.average) : '—'} tone="blue" />
        <Metric icon={Trophy} label="Most-used application" value={usage?.top ?? '—'} tone="peach" />
      </section>
      {usage && (
        <>
          <div className="section-heading"><h2>Screen-time activity</h2></div>
          {!usage.apps.length && <p className="surface usage-message mb-3">No usage recorded for these dates.</p>}
          <Suspense fallback={<p className="surface usage-message" role="status">Loading charts</p>}>
            <UsageCharts usage={usage} />
          </Suspense>
        </>
      )}
    </>
  )
}

export default function Analytics() {
  return (
    <DateRangePage title="Analytics">
      {({ start, end }) => {
        const endpoint = start === end
          ? `/api/analytics/daily?date=${start}`
          : `/api/analytics/range?start_date=${start}&end_date=${end}`
        return <AnalyticsResults key={endpoint} endpoint={endpoint} />
      }}
    </DateRangePage>
  )
}