import { useEffect, useState } from 'react'
import { parseUsage } from './usage.js'

export const REFRESH_MS = 10_000

export function useTodayUsage() {
  const [snapshot, setSnapshot] = useState({ status: 'loading', usage: null })

  useEffect(() => {
    let active = true
    let pending

    async function refresh() {
      if (pending) return
      const controller = new AbortController()
      pending = controller
      const timeout = setTimeout(() => controller.abort(), 5000)
      try {
        const response = await fetch('/api/analytics/today', { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error('Analytics request failed')
        const usage = parseUsage(await response.json())
        if (active) setSnapshot({ status: 'online', usage })
      } catch {
        if (active) setSnapshot((previous) => ({ ...previous, status: 'offline' }))
      } finally {
        clearTimeout(timeout)
        pending = undefined
      }
    }

    refresh()
    const interval = setInterval(refresh, REFRESH_MS)
    return () => {
      active = false
      pending?.abort()
      clearInterval(interval)
    }
  }, [])

  return snapshot
}
