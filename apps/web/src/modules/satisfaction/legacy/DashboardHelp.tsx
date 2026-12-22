import { type KeyboardEvent, type ReactNode, useId, useRef } from 'react'
import { CircleHelp, X, type LucideIcon } from 'lucide-react'

export function DashboardHelp({ label, title, children, icon: Icon = CircleHelp, closeLabel = 'Fechar ajuda' }: {
  label: string; title: string; children: ReactNode; icon?: LucideIcon; closeLabel?: string
}) {
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const first = useRef<HTMLButtonElement>(null)
  const last = useRef<HTMLButtonElement>(null)
  const close = () => dialog.current?.close()

  function open() {
    dialog.current?.showModal()
    body.current?.scrollTo(0, 0)
  }

  function wrapFocus(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== 'Tab') return
    const from = event.shiftKey ? first : last
    const to = event.shiftKey ? last : first
    if (event.target === from.current) {
      event.preventDefault()
      to.current?.focus()
    }
  }

  return <>
    <button ref={trigger} type="button" className="button button-secondary dashboard-help-trigger"
      aria-haspopup="dialog" onClick={open}>
      <Icon size={16} aria-hidden="true" />{label}
    </button>
    <dialog ref={dialog} className="dashboard-help-dialog" aria-labelledby={titleId} onKeyDown={wrapFocus}
      onClose={() => trigger.current?.focus({ preventScroll: true })}>
      <div className="dashboard-help-layout">
        <header className="dashboard-help-header">
          <h2 id={titleId}>{title}</h2>
          <button ref={first} type="button" className="icon-button" aria-label={closeLabel} onClick={close}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        <div ref={body} className="dashboard-help-body" tabIndex={0} role="region" aria-labelledby={titleId}>
          {children}
        </div>
        <footer className="dashboard-help-footer">
          <button ref={last} type="button" className="button button-primary" onClick={close}>Entendi</button>
        </footer>
      </div>
    </dialog>
  </>
}
