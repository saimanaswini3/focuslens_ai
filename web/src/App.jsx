import { useState } from 'react'
import { Activity, ChartNoAxesCombined, Focus, LayoutGrid, ListTodo, Menu, Monitor, Settings, Timer, X } from 'lucide-react'
import { NavLink, Route, Routes } from 'react-router-dom'
import Dashboard from './Dashboard.jsx'
import Analytics from './Analytics.jsx'
import AppUsage from './AppUsage.jsx'
import Tasks from './Tasks.jsx'
import FocusProvider from './FocusProvider.jsx'
import FocusTimer from './FocusTimer.jsx'

const pages = [
  ['/', 'Dashboard', LayoutGrid],
  ['/app-usage', 'App Usage', Monitor],
  ['/analytics', 'Analytics', ChartNoAxesCombined],
  ['/focus-timer', 'Focus Timer', Timer],
  ['/tasks', 'Tasks', ListTodo],
  ['/settings', 'Settings', Settings],
]

function Sidebar() {
  const [expanded, setExpanded] = useState(false)
  return (
    <aside className="sidebar">
      <div className="flex items-center justify-between gap-4">
        <NavLink to="/" className="brand" onClick={() => setExpanded(false)}>
          <span className="brand-mark"><Focus size={22} aria-hidden="true" /></span>
          <span>FocusLens <span className="brand-ai">AI</span></span>
        </NavLink>
        <button type="button" className="menu-toggle" aria-label={expanded ? 'Close navigation' : 'Open navigation'}
          aria-expanded={expanded} aria-controls="primary-navigation" onClick={() => setExpanded(!expanded)}>
          {expanded ? <X size={21} /> : <Menu size={21} />}
        </button>
      </div>
      <nav id="primary-navigation" aria-label="Main navigation" className={expanded ? 'navigation expanded' : 'navigation'}>
        {pages.map(([path, label, Icon]) => (
          <NavLink key={path} to={path} end={path === '/'} className="nav-link" onClick={() => setExpanded(false)}>
            <Icon size={19} aria-hidden="true" />
            {label}
          </NavLink>
        ))}
      </nav>
      <div className="sidebar-footer"><Activity size={16} aria-hidden="true" /> Local workspace</div>
    </aside>
  )
}

function Placeholder({ title, icon: Icon }) {
  return (
    <>
      <h1>{title}</h1>
      <section className="surface mt-7 grid justify-items-center gap-3 px-5 py-16 text-center">
        <span className="tile"><Icon size={23} aria-hidden="true" /></span>
        <h2>{title === 'Page not found' ? 'This route is unavailable' : 'Coming soon'}</h2>
        {title !== 'Page not found' && <p className="muted">This page is a placeholder.</p>}
      </section>
    </>
  )
}

export default function App() {
  return (
    <div className="app-shell">
      <Sidebar />
      <main className="workspace">
        <FocusProvider>
          <Routes>
            <Route index element={<Dashboard />} />
            <Route path="/analytics" element={<Analytics />} />
            <Route path="/app-usage" element={<AppUsage />} />
            <Route path="/tasks" element={<Tasks />} />
            <Route path="/focus-timer" element={<FocusTimer />} />
            {pages.slice(5).map(([path, label, Icon]) => (
              <Route key={path} path={path} element={<Placeholder title={label} icon={Icon} />} />
            ))}
            <Route path="*" element={<Placeholder title="Page not found" icon={Focus} />} />
          </Routes>
        </FocusProvider>
      </main>
    </div>
  )
}
