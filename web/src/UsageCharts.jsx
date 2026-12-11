import {
  Bar, BarChart, CartesianGrid, Cell, LabelList, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import { formatDuration } from './usage.js'

const colors = ['#7549ee', '#9a75f5', '#5782dc', '#36a895', '#e29b63', '#c6bddc']
const tooltipStyle = { border: '1px solid #e7e4ef', borderRadius: 12 }
const limit = 5

function ApplicationBars({ apps }) {
  return (
    <section className="surface chart-card">
      <h3>Time by application</h3>
      <p className="muted chart-caption">Active time, longest first</p>
      <ul className="sr-only" aria-label="Application durations">
        {apps.map((app) => <li key={app.id}>{app.name}, {formatDuration(app.seconds)}</li>)}
      </ul>
      <div className="bar-scroll" tabIndex={apps.length > 6 ? 0 : undefined}>
        <div style={{ height: Math.max(180, apps.length * 42 + 34) }}>
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <BarChart data={apps} layout="vertical" margin={{ right: 57, top: 6, bottom: 6 }}>
              <CartesianGrid horizontal={false} stroke="#ebe8f2" strokeDasharray="4 4" />
              <XAxis type="number" hide />
              <YAxis type="category" dataKey="name" width={124} tickLine={false} axisLine={false}
                tick={{ fill: '#514b61', fontSize: 12 }} interval={0}
                tickFormatter={(name) => name.length > 19 ? `${name.slice(0, 18)}…` : name} />
              <Tooltip formatter={formatDuration} cursor={{ fill: '#f4effd' }} contentStyle={tooltipStyle} />
              <Bar dataKey="seconds" name="Active time" fill={colors[0]} radius={[0, 5, 5, 0]}
                barSize={16} isAnimationActive={false}>
                <LabelList dataKey="seconds" position="right" formatter={formatDuration}
                  fill="#514b61" fontSize={11} />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </section>
  )
}

function UsageDonut({ usage }) {
  const slices = usage.apps.slice(0, limit)
  if (usage.apps.length > limit) {
    slices.push({
      id: 'remaining-applications',
      name: 'Other applications',
      seconds: usage.apps.slice(limit).reduce((total, app) => total + app.seconds, 0),
    })
  }
  const chartTotal = slices.reduce((total, app) => total + app.seconds, 0)

  return (
    <section className="surface chart-card">
      <h3>Usage breakdown</h3>
      <p className="muted chart-caption">Share of active time</p>
      <div className="donut">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <PieChart>
            <Pie data={slices} dataKey="seconds" nameKey="name" innerRadius="65%" outerRadius="91%"
              paddingAngle={slices.length > 1 ? 2 : 0} stroke="none" isAnimationActive={false}>
              {slices.map((slice, index) => <Cell key={index} fill={colors[index]} />)}
            </Pie>
            <Tooltip formatter={formatDuration} contentStyle={tooltipStyle} />
          </PieChart>
        </ResponsiveContainer>
        <div className="donut-total"><strong>{formatDuration(usage.total)}</strong><span>Total active</span></div>
      </div>
      <ul className="legend" aria-label="Usage shares">
        {slices.map((slice, index) => (
          <li key={index}>
            <span className="legend-dot" style={{ backgroundColor: colors[index] }} aria-hidden="true" />
            <span className="min-w-0 break-words">{slice.name}</span>
            <span className="legend-value">{chartTotal ? Math.round(slice.seconds / chartTotal * 100) : 0}%</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function DailyBars({ days }) {
  return (
    <section className="surface chart-card mb-3">
      <h3>Daily screen time</h3>
      <ul className="sr-only" aria-label="Daily durations">
        {days.map((day) => <li key={day.date}>{day.date}, {formatDuration(day.total)}</li>)}
      </ul>
      <div className="h-64">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <BarChart data={days} margin={{ top: 12, right: 12 }}>
            <CartesianGrid vertical={false} stroke="#ebe8f2" strokeDasharray="4 4" />
            <XAxis dataKey="date" minTickGap={20} tickFormatter={(date) => date.slice(5)} />
            <YAxis width={64} tickFormatter={formatDuration} />
            <Tooltip formatter={formatDuration} contentStyle={tooltipStyle} />
            <Bar dataKey="total" name="Active time" fill={colors[0]} radius={[5, 5, 0, 0]}
              maxBarSize={42} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </section>
  )
}

export default function UsageCharts({ usage }) {
  return (
    <>
      {usage.days && <DailyBars days={usage.days} />}
      {usage.apps.length > 0 && (
        <div className="chart-grid">
          <ApplicationBars apps={usage.apps} />
          <UsageDonut usage={usage} />
        </div>
      )}
    </>
  )
}
