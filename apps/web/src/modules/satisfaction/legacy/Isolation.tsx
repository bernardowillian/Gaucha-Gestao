import { createContext, useContext, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import '@fontsource-variable/manrope'
import styles from './styles.css?inline'

const Host = createContext<Element | null>(null)

// O slot preserva a cascata institucional dos cards sem expor os estilos do legado ao shell.
export function InstitutionalCards({ children }: { children: ReactNode }) {
  const host = useContext(Host)
  return (
    host && (
      <>
        <slot name="cards" />
        {createPortal(
          <div slot="cards" className="sat-home">
            {children}
          </div>,
          host,
        )}
      </>
    )
  )
}

export function Isolation({ children }: { children: ReactNode }) {
  const [root, setRoot] = useState<ShadowRoot>()
  return (
    <div
      className="sat-original"
      style={{ containerType: 'inline-size', containerName: 'satisfaction' }}
      ref={(node) => {
        if (node && !node.shadowRoot) setRoot(node.attachShadow({ mode: 'open' }))
      }}
    >
      {root &&
        createPortal(
          <Host.Provider value={root.host}>
            <style>{styles}</style>
            <div className="legacy-body">{children}</div>
          </Host.Provider>,
          root,
        )}
    </div>
  )
}
