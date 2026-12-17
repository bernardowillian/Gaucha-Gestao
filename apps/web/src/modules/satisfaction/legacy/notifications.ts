import { useEffect, useRef, useState } from 'react'
import { notificationsChanged, request } from './api'

export type Summary = { imports: number; reviews: number; comments: number; recovery: number }

export const pendingTypes = [
  { key: 'imports', label: 'Lotes aguardando ação', tab: 'importar', filter: 'acao' },
  { key: 'recovery', label: 'Páginas aguardando recuperação', tab: 'recuperacao', filter: 'pendentes' },
  { key: 'reviews', label: 'Votos pendentes de revisão', tab: 'revisao', filter: 'pendentes' },
  { key: 'comments', label: 'Comentários aguardando transcrição', tab: 'comentarios', filter: 'pendentes' },
] as const

export function useNotifications(location: string, campaignId?: string) {
  const endpoint = `/notifications/summary${campaignId ? `?campaign_id=${campaignId}` : ''}`
  return useLiveResource<Summary>(endpoint, location)
}

export function useLiveResource<T>(endpoint: string, location = '') {
  const [result, setResult] = useState<{ endpoint: string; data: T }>()
  const [failed, setFailed] = useState(false)
  const refresh = useRef<() => void>(() => {})
  useEffect(() => {
    const controller = new AbortController()
    let loading = false
    let dirty = false
    async function load() {
      if (controller.signal.aborted || document.visibilityState === 'hidden') return
      if (loading) {
        dirty = true
        return
      }
      loading = true
      try {
        const summary = await request<T>(endpoint, { signal: controller.signal })
        if (!controller.signal.aborted) {
          setResult({ endpoint, data: summary })
          setFailed(false)
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true)
      } finally {
        loading = false
        if (dirty) {
          dirty = false
          void load()
        }
      }
    }
    const update = () => { void load() }
    refresh.current = update
    update()
    const timer = window.setInterval(() => {
      if (!loading) update()
    }, 15_000)
    document.addEventListener('visibilitychange', update)
    window.addEventListener('focus', update)
    window.addEventListener(notificationsChanged, update)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('focus', update)
      window.removeEventListener(notificationsChanged, update)
    }
  }, [endpoint])
  const previousLocation = useRef(location)
  useEffect(() => {
    if (previousLocation.current !== location) refresh.current()
    previousLocation.current = location
  }, [location])
  return { data: result?.endpoint === endpoint ? result.data : undefined, failed, refresh: () => refresh.current() }
}
