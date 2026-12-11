import { useEffect, useState } from 'react'
import { CalendarDays } from 'lucide-react'
import { REFRESH_MS } from './useTodayUsage.js'

const dayMs = 86_400_000
const filters = [
  ['today', 'Today'], ['yesterday', 'Yesterday'], ['week', 'Last 7 Days'],
  ['month', 'Last 30 Days'], ['custom', 'Custom Date Range'],
]

export function localDate(day, offset = 0) {
  day = new Date(day)
  day.setDate(day.getDate() + offset)
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()]
    .map((part) => String(part).padStart(2, '0')).join('-')
}

function validDate(value) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) return false
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
}

function presetRange(filter, today) {
  if (filter === 'yesterday') {
    const yesterday = localDate(today, -1)
    return { start: yesterday, end: yesterday }
  }
  const offsets = { today: 0, week: -6, month: -29 }
  return { start: localDate(today, offsets[filter]), end: localDate(today) }
}

export default function DateRangePage({ title, children }) {
  const [filter, setFilter] = useState('today')
  const [today, setToday] = useState(() => new Date())
  const [draft, setDraft] = useState(() => presetRange('today', today))
  const [custom, setCustom] = useState(null)
  const [error, setError] = useState('')
  const range = filter === 'custom' ? custom : presetRange(filter, today)
  useEffect(() => {
    const interval = setInterval(() => {
      const now = new Date()
      setToday((previous) => localDate(now) === localDate(previous) ? previous : now)
    }, REFRESH_MS)
    return () => clearInterval(interval)
  }, [])

  function applyRange(event) {
    event.preventDefault()
    if (!validDate(draft.start) || !validDate(draft.end)) {
      setError('Enter a valid start and end date.')
    } else if (draft.start > draft.end) {
      setError('The end date must be on or after the start date.')
    } else if ((Date.parse(draft.end) - Date.parse(draft.start)) / dayMs >= 366) {
      setError('Select at most 366 days.')
    } else {
      setCustom(draft)
      setError('')
    }
  }

  return (
    <>
      <header className="page-header">
        <div>
          <h1>{title}</h1>
          {range && (
            <p className="date-line">
              <CalendarDays size={17} aria-hidden="true" />
              <time dateTime={range.start}>{range.start}</time>
              {range.start !== range.end && <> to <time dateTime={range.end}>{range.end}</time></>}
            </p>
          )}
        </div>
      </header>
      <form className="surface analytics-filters" onSubmit={applyRange} noValidate>
        <label>
          Date range
          <select value={filter} onChange={(event) => { setFilter(event.target.value); setError('') }}>
            {filters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {filter === 'custom' && (
          <>
            <label>Start date<input type="date" value={draft.start}
              onChange={(event) => setDraft({ ...draft, start: event.target.value })} /></label>
            <label>End date<input type="date" value={draft.end}
              onChange={(event) => setDraft({ ...draft, end: event.target.value })} /></label>
            <button type="submit">Apply dates</button>
          </>
        )}
        {error && <p className="analytics-error" role="alert">{error}</p>}
      </form>
      {range && children(range)}
    </>
  )
}
