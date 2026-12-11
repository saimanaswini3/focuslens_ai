import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { FOCUS_STORAGE_KEY, readFocusState, remainingTime, transition } from './focusTimer.js'

const Context = createContext(null)
const historyPath = '/api/focus/history'
const pageSize = 20

class FocusRequestError extends Error {
  constructor(status) {
    super('Focus API request failed')
    this.offline = [502, 503, 504].includes(status)
  }
}

async function request(path, options, signal) {
  const response = await fetch(path, {
    ...options, cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  })
  if (!response.ok) throw new FocusRequestError(response.status)
  return response.json()
}

function connectionError(error) {
  return error instanceof FocusRequestError && !error.offline || error instanceof SyntaxError
    ? 'error' : 'offline'
}

export function useFocus() {
  return useContext(Context)
}

export default function FocusProvider({ children }) {
  const { pathname } = useLocation()
  const loadHistory = ['/', '/focus-timer', '/tasks'].includes(pathname)
  const [storageError, setStorageError] = useState('')
  const [state, setState] = useState(() => {
    try {
      return readFocusState()
    } catch {
      return { active: null, queue: [], lastSession: null, goal: 120, sound: false }
    }
  })
  const [history, setHistory] = useState(null)
  const [connection, setConnection] = useState('loading')
  const [syncStatus, setSyncStatus] = useState('')
  const [page, setPage] = useState(0)
  const [revision, setRevision] = useState(0)
  const audio = useRef(null)

  const enableSound = useCallback(() => {
    if (!window.AudioContext) return
    try {
      audio.current ??= new window.AudioContext()
      if (audio.current.state !== 'running') audio.current.resume().catch(() => {})
    } catch {
      // Some browsers block audio until the next direct interaction.
    }
  }, [])

  const notify = useCallback((previous, next) => {
    const session = next.lastSession
    const context = audio.current
    if (!next.sound || session?.status !== 'completed' || session.mode === 'stopwatch' || session.session_id === previous?.lastSession?.session_id
      || context?.state !== 'running' || !navigator.locks) return

    // The timer can finish in a different tab from the tab that unlocked audio.
    const soundKey = FOCUS_STORAGE_KEY + '.sound'
    void navigator.locks.request(soundKey, () => {
      if (localStorage.getItem(soundKey) === session.session_id) return
      const oscillator = context.createOscillator()
      const volume = context.createGain()
      oscillator.frequency.value = 660
      volume.gain.value = 0.12
      oscillator.connect(volume)
      volume.connect(context.destination)
      oscillator.start()
      oscillator.stop(context.currentTime + 0.32)
      localStorage.setItem(soundKey, session.session_id)
    }).catch(() => {})
  }, [])

  const change = useCallback(async (action) => {
    if (!navigator.locks) {
      setStorageError('This browser cannot safely coordinate the timer across tabs.')
      return false
    }
    try {
      return await navigator.locks.request(FOCUS_STORAGE_KEY, () => {
        const previous = readFocusState()
        const next = transition(previous, action, Date.now())
        if (next !== previous) localStorage.setItem(FOCUS_STORAGE_KEY, JSON.stringify(next))
        setState(next)
        setStorageError('')
        notify(previous, next)
        return next !== previous
      })
    } catch {
      setStorageError('The timer could not save to browser storage. Keep this tab open and check that storage is available.')
      return false
    }
  }, [notify])

  useEffect(() => {
    function read(previousRaw) {
      try {
        const next = readFocusState()
        setState(next)
        if (previousRaw) notify(JSON.parse(previousRaw), next)
      } catch {
        setStorageError('Saved timer data could not be read from browser storage.')
      }
    }
    function sync(event) {
      if ([null, FOCUS_STORAGE_KEY].includes(event.key)) read(event.oldValue)
    }
    read()
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [notify])

  useEffect(() => {
    const timer = state.active
    if (!timer || timer.runningSince === null || timer.mode === 'stopwatch') return
    function check() {
      if (remainingTime(timer, Date.now()) === 0) void change({ type: 'expire', id: timer.id })
    }
    check()
    const interval = setInterval(check, 500)
    document.addEventListener('visibilitychange', check)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', check)
    }
  }, [state.active, change])

  const hasQueue = state.queue.length > 0
  useEffect(() => {
    if (!hasQueue) {
      setSyncStatus('')
      return
    }
    const controller = new AbortController()
    let running = false
    async function flush() {
      if (running) return
      running = true
      let saved = false
      let failed = ''
      try {
        for (const session of readFocusState().queue) {
          if (controller.signal.aborted) break
          try {
            await request(`/api/focus/sessions/${session.session_id}`, {
              method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(session),
            }, controller.signal)
          } catch (error) {
            failed = connectionError(error)
            if (failed === 'offline') break
            continue
          }
          if (controller.signal.aborted) break
          saved = await change({ type: 'ack', id: session.session_id }) || saved
        }
      } catch {
        failed = 'error'
      } finally {
        running = false
        if (!controller.signal.aborted) {
          setSyncStatus(failed)
          if (saved) setRevision((previous) => previous + 1)
        }
      }
    }
    void flush()
    const interval = setInterval(flush, 3000)
    window.addEventListener('online', flush)
    return () => {
      controller.abort()
      clearInterval(interval)
      window.removeEventListener('online', flush)
    }
  }, [hasQueue, change])

  useEffect(() => {
    if (!loadHistory) return
    const controller = new AbortController()
    let running = false
    async function refresh() {
      if (running) return
      running = true
      try {
        const body = await request(`${historyPath}?limit=${pageSize}&offset=${page * pageSize}`, {}, controller.signal)
        if (!body || !Array.isArray(body.sessions) || !Number.isFinite(body.today_focus_ms)) {
          throw new SyntaxError('Invalid focus history')
        }
        if (!controller.signal.aborted) {
          setHistory({ ...body, page })
          setConnection('online')
        }
      } catch (error) {
        if (!controller.signal.aborted) setConnection(connectionError(error))
      } finally {
        running = false
      }
    }
    void refresh()
    const interval = setInterval(refresh, 10_000)
    return () => {
      clearInterval(interval)
      controller.abort()
    }
  }, [loadHistory, page, revision])

  return (
    <Context.Provider value={{
      state, history, connection, storageError, syncStatus, change, enableSound, page, setPage,
    }}>
      {children}
    </Context.Provider>
  )
}
