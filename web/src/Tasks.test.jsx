import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.jsx'

const todayTask = {
  task_id: '1057bb2f-1c6c-47e0-9d24-409af08b1c92', title: 'Read notes', description: null,
  category: 'Study', priority: 'Medium', due_date: '2026-12-11', status: 'Pending',
}
const upcoming = {
  ...todayTask, task_id: 'future', title: 'Write report', description: 'Draft the outline',
  priority: 'High', category: 'Work', due_date: '2026-12-13', status: 'In Progress',
}
const overdue = { ...todayTask, task_id: 'late', title: 'Fix bug', priority: 'High', due_date: '2026-12-10' }
const completed = { ...todayTask, task_id: 'done', title: 'Send email', due_date: '2026-12-09', status: 'Completed' }
const response = (body, status = 200) => ({ ok: true, status, json: async () => body })
const failed = (status) => ({ ok: false, status })

function openTasks(fetch) {
  vi.stubGlobal('fetch', (url, options) => url.startsWith('/api/focus/')
    ? Promise.resolve(response({
      today_focus_ms: 60_000, today_completed_focus: 0, focus_since_long_break: 0,
      sessions: [], task_focus_ms: { [todayTask.task_id]: 60_000 }, has_more: false,
    })) : fetch(url, options))
  render(<MemoryRouter initialEntries={['/tasks']}><App /></MemoryRouter>)
}

function findTask(title) {
  const list = screen.getByRole('list', { name: 'Tasks' })
  return within(within(list).getByRole('heading', { name: title }).closest('li'))
}

function change(label, value, region = screen) {
  fireEvent.change(region.getByLabelText(label), { target: { value } })
}

function view(name) {
  fireEvent.click(within(screen.getByRole('group', { name: 'Task views' })).getByRole('button', { name }))
}

describe('tasks', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 11, 12))
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('creates, edits, completes and reopens a task, and requires confirmation to delete it', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response(todayTask, 201))
      .mockResolvedValueOnce(response({ ...todayTask, status: 'In Progress', priority: 'High' }))
      .mockResolvedValueOnce(response({ ...todayTask, status: 'Completed', priority: 'High' }))
      .mockResolvedValueOnce(response({ ...todayTask, status: 'Pending', priority: 'High' }))
      .mockResolvedValueOnce(response(null, 204))
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    await act(async () => { openTasks(fetch) })
    expect(screen.getByText('No tasks yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'New task' }))
    const form = within(screen.getByRole('form', { name: 'New task' }))
    expect(form.getByLabelText('Due date').value).toBe('2026-12-11')
    change('Title', '  ', form)
    fireEvent.click(form.getByRole('button', { name: 'Create task' }))
    expect(screen.getByRole('alert').textContent).toBe('Enter a task title.')
    change('Title', '  Read notes  ', form)
    await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Create task' })) })
    const [createUrl, createOptions] = fetch.mock.calls[1]
    expect(createUrl).toBe('/api/tasks')
    expect(createOptions.method).toBe('POST')
    expect(JSON.parse(createOptions.body)).toEqual({
      title: 'Read notes', description: null, category: 'Study', priority: 'Medium',
      due_date: '2026-12-11', status: 'Pending',
    })

    fireEvent.click(findTask('Read notes').getByRole('button', { name: 'Edit' }))
    const edit = within(screen.getByRole('form', { name: 'Edit task' }))
    change('Status', 'In Progress', edit)
    change('Priority', 'High', edit)
    await act(async () => { fireEvent.click(edit.getByRole('button', { name: 'Save changes' })) })
    const url = `/api/tasks/${todayTask.task_id}`
    expect(fetch.mock.calls[2]).toEqual([url, expect.objectContaining({ method: 'PATCH' })])
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ status: 'In Progress', priority: 'High' })
    expect(findTask('Read notes').getByText('In Progress')).toBeTruthy()

    await act(async () => { fireEvent.click(findTask('Read notes').getByRole('button', { name: 'Complete' })) })
    expect(JSON.parse(fetch.mock.calls[3][1].body)).toEqual({ status: 'Completed' })
    expect(screen.getByRole('progressbar').value).toBe(1)
    view('Completed')
    await act(async () => { fireEvent.click(findTask('Read notes').getByRole('button', { name: 'Reopen' })) })
    expect(JSON.parse(fetch.mock.calls[4][1].body)).toEqual({ status: 'Pending' })
    expect(screen.getByRole('progressbar').value).toBe(0)

    view('All Tasks')
    fireEvent.click(findTask('Read notes').getByRole('button', { name: 'Delete' }))
    expect(fetch).toHaveBeenCalledTimes(5)
    await act(async () => { fireEvent.click(findTask('Read notes').getByRole('button', { name: 'Delete' })) })
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[5]).toEqual([url, expect.objectContaining({ method: 'DELETE' })])
    expect(screen.getByText('No tasks yet.')).toBeTruthy()
  })

  it('shows summary and filters, sorts, and switches calendar views locally', async () => {
    const fetch = vi.fn().mockResolvedValue(response([todayTask, upcoming, overdue, completed]))
    await act(async () => { openTasks(fetch) })
    const summary = within(screen.getByRole('region', { name: 'Task summary' }))
    for (const [label, value] of [['Total tasks', '4'], ['Completed tasks', '1'], ['Pending tasks', '3'], ['Overdue tasks', '1']]) {
      expect(within(summary.getByRole('heading', { name: label }).closest('article')).getByText(value)).toBeTruthy()
    }
    expect(findTask('Read notes').getByText('Focus time: 1m')).toBeTruthy()
    expect(summary.getByRole('progressbar', { name: 'Completion progress 25%' }).position).toBe(0.25)
    const titles = () => within(screen.getByRole('list', { name: 'Tasks' })).getAllByRole('heading').map((item) => item.textContent)
    expect(titles()).toEqual(['Send email', 'Fix bug', 'Read notes', 'Write report'])
    change('Due date sort', 'desc')
    expect(titles()).toEqual(['Write report', 'Read notes', 'Fix bug', 'Send email'])
    change('Filter by priority', 'High')
    expect(titles()).toEqual(['Write report', 'Fix bug'])
    change('Filter by status', 'In Progress')
    expect(titles()).toEqual(['Write report'])
    change('Search tasks', 'OUTLINE')
    expect(titles()).toEqual(['Write report'])
    change('Search tasks', 'missing')
    expect(screen.getByText('No tasks match this view and filters.')).toBeTruthy()
    change('Search tasks', '')
    change('Filter by priority', '')
    view('Today')
    expect(titles()).toEqual(['Read notes'])
    view('Upcoming')
    expect(titles()).toEqual(['Write report'])
    view('Completed')
    expect(titles()).toEqual(['Send email'])
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('distinguishes loading, request errors and offline, then recovers without losing a draft', async () => {
    let finishLoad
    const fetch = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { finishLoad = resolve }))
      .mockResolvedValueOnce(failed(422))
      .mockResolvedValueOnce(failed(502))
      .mockResolvedValueOnce(response([todayTask]))
    openTasks(fetch)
    expect(screen.getByText('Loading tasks')).toBeTruthy()
    await act(async () => { finishLoad(response([todayTask])) })
    fireEvent.click(screen.getByRole('button', { name: 'New task' }))
    const form = within(screen.getByRole('form', { name: 'New task' }))
    change('Title', 'Keep this draft', form)
    const submit = form.getByRole('button', { name: 'Create task' })
    await act(async () => { fireEvent.click(submit) })
    expect(screen.getByRole('alert').textContent).toMatch(/check the task fields/i)
    await act(async () => { fireEvent.click(submit) })
    expect(screen.getByText('Backend offline')).toBeTruthy()
    expect(submit.disabled).toBe(true)
    expect(findTask('Read notes').getByRole('button', { name: 'Complete' }).disabled).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(screen.getByText('Backend connected')).toBeTruthy()
    expect(form.getByLabelText('Title').value).toBe('Keep this draft')
    expect(submit.disabled).toBe(false)
  })
})
