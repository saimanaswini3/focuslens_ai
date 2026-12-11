import { Link } from 'react-router-dom'
import { useFocus } from './FocusProvider.jsx'
import { formatDuration } from './usage.js'

export default function FocusSummary({ dashboard = false }) {
  const { state, history, connection } = useFocus()
  const target = state.goal * 60_000
  const focused = history?.today_focus_ms ?? 0
  const percent = Math.round(Math.min(100, focused / target * 100))
  return (
    <section className="surface chart-card focus-summary" aria-label="Focus summary" aria-busy={connection === 'loading'}>
      <div className="focus-summary-heading">
        <h2>Focus today</h2>
        {dashboard && <Link to="/focus-timer">Open Focus Timer</Link>}
      </div>
      {history && (
        <>
          <dl>
            <div><dt>Focus time</dt><dd>{formatDuration(focused / 1000)}</dd></div>
            <div><dt>Completed focus sessions</dt><dd>{history.today_completed_focus}</dd></div>
          </dl>
          <div className="task-progress">
            <label htmlFor="focus-progress">Daily goal: {formatDuration(target / 1000)} <strong>{percent}%</strong></label>
            <progress id="focus-progress" value={Math.min(focused, target)} max={target}>{percent}%</progress>
          </div>
        </>
      )}
      {connection === 'loading' && <p className="muted" role="status">Loading focus totals</p>}
      {connection === 'offline' && <p className="muted" role="status">{history
        ? 'Focus totals may be out of date. Reconnecting automatically.' : 'Focus totals are offline. Reconnecting automatically.'}</p>}
      {connection === 'error' && <p className="analytics-error" role="alert">Focus totals could not be loaded.</p>}
      {state.queue.length > 0 && <p className="muted" role="status">{state.queue.length} focus timer records waiting to sync.</p>}
    </section>
  )
}
