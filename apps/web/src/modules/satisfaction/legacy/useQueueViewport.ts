import { useLayoutEffect, useRef } from 'react'

export function useQueueViewport(selection: string | undefined, loading: boolean) {
  const workspace = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const prior = useRef<{ y: number; listTop: number } | undefined>(undefined)
  const lastSelection = useRef<string | undefined>(undefined)

  function preserve() {
    const y = window.scrollY
    const area = workspace.current
    if (area) {
      // Preserve enough document height even when a queue page loses its last row.
      const below = document.documentElement.scrollHeight - area.getBoundingClientRect().bottom - y
      area.style.minHeight = `${Math.max(0, window.innerHeight - area.getBoundingClientRect().top - below)}px`
    }
    prior.current = { y, listTop: list.current?.scrollTop ?? 0 }
  }

  function reset() {
    prior.current = undefined
    if (workspace.current) workspace.current.style.minHeight = ''
    if (list.current) list.current.scrollTop = 0
  }

  useLayoutEffect(() => {
    const saved = prior.current
    const queue = list.current
    if (saved) {
      if (queue) queue.scrollTop = saved.listTop
      if (window.scrollY !== saved.y) window.scrollTo({ top: saved.y, behavior: 'instant' })
      if (!loading) prior.current = undefined
    }
    if (!loading && queue && lastSelection.current !== selection) {
      const row = queue.querySelector('[aria-pressed="true"]')?.closest('li')
      if (row) {
        const viewport = queue.getBoundingClientRect()
        const bounds = row.getBoundingClientRect()
        if (bounds.bottom > viewport.bottom) queue.scrollTop += bounds.bottom - viewport.bottom
        else if (bounds.top < viewport.top) queue.scrollTop += bounds.top - viewport.top
      }
    }
    if (!loading) lastSelection.current = selection
  })

  return { workspace, list, preserve, reset }
}
