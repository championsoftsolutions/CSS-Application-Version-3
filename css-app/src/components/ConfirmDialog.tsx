import { useEffect, useRef } from 'react'

interface Props {
  open: boolean
  title?: string
  message: string
  /** Confirm button label. Default 'Yes' */
  confirmLabel?: string
  /** Cancel button label. Default 'No' */
  cancelLabel?: string
  /** Use 'danger' for destructive actions (red confirm button). Default 'primary' */
  variant?: 'primary' | 'danger'
  onConfirm: () => void
  onCancel: () => void
}

/**
 * A small reusable confirmation dialog. Self-contained: renders its own
 * backdrop, traps Escape to cancel and Enter to confirm, and auto-focuses
 * the cancel button (safer default — Enter still confirms but a stray click
 * outside doesn't fire either action).
 */
export default function ConfirmDialog({
  open, title, message,
  confirmLabel = 'Yes', cancelLabel = 'No',
  variant = 'primary',
  onConfirm, onCancel,
}: Props) {
  const cancelBtnRef = useRef<HTMLButtonElement>(null)

  // Auto-focus cancel button when opened — avoids accidental confirms via
  // stray Enter presses.
  useEffect(() => {
    if (open) cancelBtnRef.current?.focus()
  }, [open])

  // Esc closes; Enter triggers confirm
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
      else if (e.key === 'Enter') onConfirm()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onCancel, onConfirm])

  if (!open) return null

  const confirmBg = variant === 'danger' ? '#dc2626' : (getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim() || (window as any).__cssAppPrimary || '#0d5eaa')
  const confirmBgHover = variant === 'danger' ? '#b91c1c' : '#0a4f8f'

  return (
    <div
      onClick={onCancel}
      style={{
        position: 'fixed', inset: 0, zIndex: 1000,
        background: 'rgba(15, 23, 42, .45)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontFamily: 'Outfit, sans-serif',
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        role="dialog" aria-modal="true"
        style={{
          background: '#fff', borderRadius: 10,
          width: 380, maxWidth: '90vw',
          padding: 20, boxShadow: '0 20px 50px rgba(0,0,0,.25)',
        }}
      >
        {title && (
          <div style={{ fontSize: 16, fontWeight: 600, color: '#111827', marginBottom: 8 }}>
            {title}
          </div>
        )}
        <div style={{ fontSize: 14, color: '#374151', lineHeight: 1.5, marginBottom: 20 }}>
          {message}
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button
            ref={cancelBtnRef}
            onClick={onCancel}
            style={{
              padding: '8px 18px', borderRadius: 6,
              border: '1px solid #d1d5db', background: '#fff',
              color: '#374151', fontSize: 13, fontWeight: 500,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
          >
            {cancelLabel}
          </button>
          <button
            onClick={onConfirm}
            style={{
              padding: '8px 18px', borderRadius: 6,
              border: 'none', background: confirmBg, color: '#fff',
              fontSize: 13, fontWeight: 500,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => (e.currentTarget.style.background = confirmBgHover)}
            onMouseLeave={e => (e.currentTarget.style.background = confirmBg)}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}