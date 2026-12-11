import { useCallback, useEffect, useRef, useState } from 'react'

const endpoint = '/api/tasks'

class TaskRequestError extends Error {
  constructor(response) {
    super(response.status === 404 ? 'This task no longer exists. Refresh the list.'
      : response.status === 422 ? 'Check the task fields and try again.'
        : 'The local API could not process the request. Try again.')
    this.offline = [502, 503, 504].includes(response.status)
  }
}

export function useTasks() {
  const [tasks, setTasks] = useState(null)
  const [connection, setConnection] = useState('loading')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const pending = useRef(null)

  const request = useCallback(async (path, options, apply) => {
    if (pending.current) return false
    const controller = new AbortController()
    pending.current = controller
    const timeout = setTimeout(() => controller.abort(), 5000)
    setError('')
    try {
      const response = await fetch(path, { ...options, cache: 'no-store', signal: controller.signal })
      if (!response.ok) throw new TaskRequestError(response)
      const result = response.status === 204 ? null : await response.json()
      if (pending.current !== controller) return false
      apply(result)
      setConnection('online')
      return true
    } catch (failure) {
      if (pending.current === controller) {
        if (failure instanceof TaskRequestError && !failure.offline) {
          setConnection('error')
          setError(failure.message)
        } else if (failure instanceof SyntaxError) {
          setConnection('error')
          setError('The local API returned an unreadable response.')
        } else {
          setConnection('offline')
        }
      }
      return false
    } finally {
      clearTimeout(timeout)
      if (pending.current === controller) pending.current = null
    }
  }, [])

  const refresh = useCallback(async () => {
    if (pending.current) return
    setRefreshing(true)
    await request(endpoint, {}, (result) => {
      if (!Array.isArray(result)) throw new SyntaxError('Expected a task list')
      setTasks(result)
    })
    setRefreshing(false)
  }, [request])

  useEffect(() => {
    refresh()
    return () => {
      const controller = pending.current
      pending.current = null
      controller?.abort()
    }
  }, [refresh])

  useEffect(() => {
    if (connection !== 'offline') return
    const interval = setInterval(refresh, 10_000)
    return () => clearInterval(interval)
  }, [connection, refresh])

  async function change(method, taskId, fields) {
    if (pending.current) return false
    setSaving(true)
    const options = { method }
    if (fields) {
      options.headers = { 'Content-Type': 'application/json' }
      options.body = JSON.stringify(fields)
    }
    const success = await request(taskId ? `${endpoint}/${encodeURIComponent(taskId)}` : endpoint, options, (task) => {
      setTasks((previous) => {
        if (method === 'DELETE') return previous.filter((item) => item.task_id !== taskId)
        if (method === 'POST') return [...previous, task]
        return previous.map((item) => item.task_id === taskId ? task : item)
      })
    })
    setSaving(false)
    return success
  }

  return { tasks, connection, error, saving, refreshing, refresh, change }
}
