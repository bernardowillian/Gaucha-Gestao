import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { AlertCircle, type LucideIcon } from 'lucide-react'
import { errorMessage } from './api'

export function PageHeading({ title, description, actions }: {
  title: string
  description: string
  actions?: ReactNode
}) {
  return <header className="page-heading">
    <div><h1>{title}</h1><p>{description}</p></div>
    {actions && <div className="heading-actions">{actions}</div>}
  </header>
}

export function EmptyState({ icon: Icon, title, children }: {
  icon: LucideIcon
  title: string
  children?: ReactNode
}) {
  return <div className="empty-state">
    <div className="icon-tile"><Icon size={21} aria-hidden="true" /></div>
    <strong>{title}</strong>
    {children && <p>{children}</p>}
  </div>
}

export function ErrorState({ message, retry }: { message: string; retry?: () => void }) {
  return <div className="notice notice-error" role="alert">
    <AlertCircle size={19} aria-hidden="true" />
    <span>{message}</span>
    {retry && <button className="button button-secondary" onClick={retry}>Tentar novamente</button>}
  </div>
}

export function useResource<T>(key: string, load: (signal: AbortSignal) => Promise<T>, retainFor?: string) {
  const [result, setResult] = useState<{
    key: string; scope?: string; attempt: number; data?: T; error?: string
  }>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal).then(
      data => {
        if (!controller.signal.aborted) setResult({ key, scope: retainFor, attempt, data })
      },
      failure => {
        if (controller.signal.aborted) return
        const error = errorMessage(failure)
        setResult(previous => ({
          key, scope: retainFor, attempt, error,
          data: retainFor !== undefined && previous?.key === key ? previous.data : undefined,
        }))
      },
    )
    return () => controller.abort()
  }, [key, load, attempt, retainFor])

  const reload = useCallback(() => {
    if (retainFor === undefined) setResult(undefined)
    setAttempt(value => value + 1)
  }, [retainFor])
  const current = result?.key === key || (retainFor !== undefined && result?.scope === retainFor) ? result : undefined
  return {
    data: current?.data,
    error: current?.error,
    dataKey: current?.key,
    refreshing: current?.key !== key || current.attempt !== attempt,
    reload,
  }
}
