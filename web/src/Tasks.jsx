import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, Clock3, ListTodo, TriangleAlert, Wifi, WifiOff } from 'lucide-react'
import { Metric } from './Dashboard.jsx'
import { localDate } from './DateRangePage.jsx'
import { useFocus } from './FocusProvider.jsx'
import { formatDuration } from './usage.js'
import { useTasks } from './useTasks.js'

const categories = ['Study', 'Coding', 'Project', 'Work', 'Personal']
const priorities = ['High', 'Medium', 'Low']
const statuses = ['Pending', 'In Progress', 'Completed']
const views = ['Today', 'Upcoming', 'Completed', 'All Tasks']
const dueFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const editableFields = ['title', 'description', 'category', 'priority', 'due_date', 'status']

function TaskForm({ task, today, disabled, onSave, onCancel }) {
  const [draft, setDraft] = useState(() => task ?? {
    title: '', description: '', category: 'Study', priority: 'Medium', due_date: today, status: 'Pending',
  })
  const [formError, setFormError] = useState('')
  const titleInput = useRef(null)

  useEffect(() => { titleInput.current?.focus() }, [])

  function field(name) {
    return {
      value: draft[name] ?? '',
      onChange: (event) => {
        setDraft({ ...draft, [name]: event.target.value })
        setFormError('')
      },
    }
  }

  function submit(event) {
    event.preventDefault()
    if (disabled) return
    const title = draft.title.trim()
    if (!title) {
      setFormError('Enter a task title.')
      titleInput.current?.focus()
      return
    }
    const fields = { ...draft, title, description: draft.description?.trim() || null }
    const changes = Object.fromEntries(editableFields
      .filter((name) => !task || fields[name] !== task[name])
      .map((name) => [name, fields[name]]))
    if (Object.keys(changes).length) onSave(changes)
    else onCancel()
  }

  return (
    <form className="surface chart-card task-form" onSubmit={submit} aria-label={task ? 'Edit task' : 'New task'}>
      <h2>{task ? 'Edit task' : 'New task'}</h2>
      <label>Title<input {...field('title')} ref={titleInput} required maxLength={200} /></label>
      <label>Description<textarea {...field('description')} rows={3} maxLength={5000} /></label>
      <div className="task-form-fields">
        <label>Category<select {...field('category')}>{categories.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Priority<select {...field('priority')}>{priorities.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Due date<input type="date" {...field('due_date')} required min="0001-01-01" max="9999-12-31" /></label>
        <label>Status<select {...field('status')}>{statuses.map((item) => <option key={item}>{item}</option>)}</select></label>
      </div>
      {formError && <p role="alert" className="analytics-error">{formError}</p>}
      <div className="task-actions">
        <button type="submit" className="task-primary" disabled={disabled}>{task ? 'Save changes' : 'Create task'}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}

function isOverdue(task, today) {
  return task.status !== 'Completed' && task.due_date < today
}

function TaskSummary({ tasks, today }) {
  const completed = tasks?.filter((task) => task.status === 'Completed').length
  const pending = tasks && tasks.length - completed
  const overdue = tasks?.filter((task) => isOverdue(task, today)).length
  const percent = tasks?.length ? Math.round((completed / tasks.length) * 100) : 0
  return (
    <section aria-label="Task summary" className="task-summary">
      <div className="metric-grid task-metrics">
        <Metric icon={ListTodo} label="Total tasks" value={tasks?.length ?? '—'} />
        <Metric icon={CheckCircle2} label="Completed tasks" value={completed ?? '—'} tone="blue" />
        <Metric icon={Clock3} label="Pending tasks" value={pending ?? '—'} note="Includes in-progress tasks" />
        <Metric icon={TriangleAlert} label="Overdue tasks" value={overdue ?? '—'} tone="peach" />
      </div>
      {tasks && (
        <div className="surface chart-card task-progress">
          <label htmlFor="task-progress">Completion progress <strong>{percent}%</strong></label>
          <progress id="task-progress" value={completed} max={tasks.length || 1}>{percent}%</progress>
        </div>
      )}
    </section>
  )
}

function TaskList({ tasks, today, focusTotals, disabled, onEdit, onChange, onDelete }) {
  return (
    <ul className="surface task-list" aria-label="Tasks">
      {tasks.map((task) => {
        const done = task.status === 'Completed'
        return (
          <li key={task.task_id}>
            <article>
              <h3>{task.title}</h3>
              {task.description && <p className="task-description muted">{task.description}</p>}
              <p className="task-meta muted">
                <span>{task.category}</span><span>{task.priority} priority</span><span>{task.status}</span>
                <span>Due <time dateTime={task.due_date}>{dueFormat.format(new Date(task.due_date))}</time></span>
                {focusTotals && <span>Focus time: {formatDuration((focusTotals[task.task_id] ?? 0) / 1000)}</span>}
                {isOverdue(task, today) && <strong className="analytics-error">Overdue</strong>}
              </p>
            </article>
            <div className="task-actions">
              <button type="button" disabled={disabled} onClick={() => onChange(task, done ? 'Pending' : 'Completed')}>
                {done ? 'Reopen' : 'Complete'}
              </button>
              <button type="button" disabled={disabled} onClick={() => onEdit(task)}>Edit</button>
              <button type="button" disabled={disabled} className="task-delete" onClick={() => onDelete(task)}>Delete</button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

const viewMatches = {
  Today: (task, today) => task.due_date === today && task.status !== 'Completed',
  Upcoming: (task, today) => task.due_date > today && task.status !== 'Completed',
  Completed: (task) => task.status === 'Completed',
  'All Tasks': () => true,
}

export default function Tasks() {
  const { history } = useFocus()
  const { tasks, connection, error, saving, refreshing, refresh, change } = useTasks()
  const [today, setToday] = useState(() => localDate(new Date()))
  const [view, setView] = useState('All Tasks')
  const [search, setSearch] = useState('')
  const [priority, setPriority] = useState('')
  const [status, setStatus] = useState('')
  const [sort, setSort] = useState('asc')
  const [form, setForm] = useState(null)
  const [notice, setNotice] = useState('')
  const disabled = saving || refreshing || connection === 'offline' || !tasks
  const ConnectionIcon = connection === 'offline' ? WifiOff : Wifi
  const needle = search.trim().toLowerCase()

  useEffect(() => {
    const interval = setInterval(() => setToday(localDate(new Date())), 10_000)
    return () => clearInterval(interval)
  }, [])

  const shown = tasks?.filter((task) => viewMatches[view](task, today)
    && (!priority || task.priority === priority) && (!status || task.status === status)
    && [task.title, task.description, task.category].some((value) => value?.toLowerCase().includes(needle)))
    .sort((a, b) => (sort === 'asc' ? 1 : -1) * a.due_date.localeCompare(b.due_date)
      || a.title.localeCompare(b.title))

  async function save(fields) {
    setNotice('')
    if (await change(form.task ? 'PATCH' : 'POST', form.task?.task_id, fields)) {
      setForm(null)
      setNotice(form.task ? 'Task updated.' : 'Task created.')
    }
  }

  async function setTaskStatus(task, nextStatus) {
    setNotice('')
    if (await change('PATCH', task.task_id, { status: nextStatus })) {
      setNotice(nextStatus === 'Completed' ? 'Task completed.' : 'Task reopened.')
    }
  }

  async function remove(task) {
    if (!window.confirm(`Delete “${task.title}”?`)) return
    setNotice('')
    if (await change('DELETE', task.task_id)) {
      if (form?.task?.task_id === task.task_id) setForm(null)
      setNotice('Task deleted.')
    }
  }

  return (
    <>
      <header className="page-header">
        <h1>Tasks</h1>
        <p className={`connection ${connection}`} role="status">
          <ConnectionIcon size={16} aria-hidden="true" />
          {{ loading: 'Loading tasks', online: 'Backend connected', error: 'Task request failed', offline: 'Backend offline' }[connection]}
        </p>
      </header>
      {(connection === 'offline' || error) && (
        <div className="stale-note task-feedback">
          <p role={error ? 'alert' : 'status'}>{error || (tasks
            ? 'Showing the last saved task list. Changes are paused while the API reconnects.'
            : 'Start the local API to load tasks. Reconnecting automatically.')}</p>
          <button type="button" onClick={refresh} disabled={saving || refreshing}>Refresh tasks</button>
        </div>
      )}
      <p className={notice ? 'task-notice' : 'sr-only'} role="status">{notice}</p>
      <TaskSummary tasks={tasks} today={today} />
      <div className="section-heading">
        <h2>Task list</h2>
        <button type="button" className="task-primary" disabled={disabled} onClick={() => setForm({})}>New task</button>
      </div>
      {form && (
        <TaskForm key={form.task?.task_id ?? 'new'} task={form.task} today={today} disabled={disabled}
          onSave={save} onCancel={() => setForm(null)} />
      )}
      <div className="task-views" role="group" aria-label="Task views">
        {views.map((item) => (
          <button key={item} type="button" aria-pressed={view === item}
            onClick={() => { setView(item); setStatus('') }}>{item}</button>
        ))}
      </div>
      <div className="surface analytics-filters">
        <label>Search tasks<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <label>Filter by priority<select value={priority} onChange={(event) => setPriority(event.target.value)}>
          <option value="">All priorities</option>{priorities.map((item) => <option key={item}>{item}</option>)}
        </select></label>
        <label>Filter by status<select value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">All statuses</option>{statuses.map((item) => <option key={item}>{item}</option>)}
        </select></label>
        <label>Due date sort<select value={sort} onChange={(event) => setSort(event.target.value)}>
          <option value="asc">Earliest first</option><option value="desc">Latest first</option>
        </select></label>
      </div>
      {shown?.length > 0 && <TaskList tasks={shown} today={today} focusTotals={history?.task_focus_ms} disabled={disabled}
        onEdit={(task) => setForm({ task })} onChange={setTaskStatus} onDelete={remove} />}
      {shown?.length === 0 && (
        <p className="surface usage-message">{tasks.length ? 'No tasks match this view and filters.' : 'No tasks yet.'}</p>
      )}
    </>
  )
}
