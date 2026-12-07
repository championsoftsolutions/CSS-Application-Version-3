// ── FormToolbar.tsx ───────────────────────────────────────────────────────────
// Matches Oracle FormToolbar design.
// Left:  Form caption · record badge · status badges (Save Locked, etc.)
// Right: New · Search · Save · Save & New · Attachment · Delete · Print · ListView


import toast from 'react-hot-toast'
import { getPrintDesigns, findPrintDesign, printDesign, buildDesignHtml, DESIGN_PREFIX } from '../print/designPrint'
import { apiInstance } from '../../api'
import { useFormState } from '../service/FormContext'
import { FormStatus } from '../service/FormService'
import { appService } from '../../services/AppService'
import { useEffect, useRef, useState } from 'react'
import AuditPanel from '../../components/AuditPanel'
import DPDPAuditPanel from '../../components/DPDPAuditPanel'
import { dpdpService } from '../../services/DPDPService'
import { createPortal } from 'react-dom'
import { readableThemeText } from '../layout/themeTokens'
import { fillFromInvoice } from '../service/invoiceFill'

function getPrimary() {
  const cssVar = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
  if (cssVar) return cssVar
  return (getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()) || (window as any).__cssAppPrimary || appService.profile?.theme?.light?.primary || '#0d5eaa'
}

// ── SVG icon map ──────────────────────────────────────────────────────────────
function BtnIcon({ name, color, size = 13 }: { name: string; color: string; size?: number }) {
  const s = { width: size, height: size, flexShrink: 0 as const }
  const p = { fill: 'none', stroke: color, strokeWidth: 2.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  switch (name) {
    case 'new': return <svg viewBox="0 0 24 24" style={s} {...p}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>
    case 'search': return <svg viewBox="0 0 24 24" style={s} {...p}><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
    case 'save': return <svg viewBox="0 0 24 24" style={s} {...p}><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
    case 'savenew': return <svg viewBox="0 0 24 24" style={s} {...p}><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><line x1="12" y1="3" x2="12" y2="8"/><line x1="9.5" y1="5.5" x2="14.5" y2="5.5"/></svg>
    case 'aifill': return <svg viewBox="0 0 24 24" style={s} {...p}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M9 13l2 2 4-4"/></svg>
    case 'attach': return <svg viewBox="0 0 24 24" style={s} {...p}><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
    case 'delete': return <svg viewBox="0 0 24 24" style={s} {...p}><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>
    case 'audit': return <svg viewBox="0 0 24 24" style={s} {...p}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
    case 'dpdp': return <svg viewBox="0 0 24 24" style={s} {...p}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
    case 'cancel': return <svg viewBox="0 0 24 24" style={s} {...p}><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>
    case 'listview': return <svg viewBox="0 0 24 24" style={s} {...p}><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
    default: return null
  }
}

// ── Toolbar button ────────────────────────────────────────────────────────────
function Btn({ label, icon, onClick, disabled = false, danger = false, active = false, title, shortcut }: {
  label: string; icon?: string; onClick: () => void
  disabled?: boolean; danger?: boolean; active?: boolean; title?: string
  /** Keyboard shortcut shown in the tooltip, e.g. 'Alt+N' (the key itself is wired in FormToolbar) */
  shortcut?: string
}) {
  const primary = getPrimary()
  const primaryText = readableThemeText(primary)   // theme colour darkened until it reads on white
  const isMobile = window.innerWidth <= 900
  const customTheme = document.documentElement.classList.contains('css-custom-theme')
  const labelColor = disabled ? '#d1d5db' : danger ? '#dc2626' : active ? primaryText : customTheme ? primaryText : '#374151'
  const iconColor  = disabled ? '#d1d5db' : danger ? '#dc2626' : active ? primaryText : customTheme ? primaryText : '#6b7280'
  const base: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 5,
    padding: isMobile ? '5px 7px' : '5px 13px', borderRadius: 5,
    border: '1px solid',
    borderColor: disabled ? '#e5e7eb' : danger ? '#fca5a5' : customTheme ? `${primary}40` : '#d1d5db',
    background: disabled ? '#f9fafb' : active ? `${primary}15` : '#fff',
    color: labelColor,
    fontSize: 12, fontWeight: 600, cursor: disabled ? 'not-allowed' : 'pointer',
    fontFamily: 'Outfit, sans-serif', whiteSpace: 'nowrap' as const,
    transition: 'all .12s', userSelect: 'none' as const,
    flexShrink: 0,
  }
  return (
    <button disabled={disabled} onClick={onClick} style={base} title={(title || label) + (shortcut ? ` (${shortcut})` : '')} data-kb={shortcut}
      onMouseEnter={e => {
        if (!disabled) {
          (e.currentTarget as HTMLElement).style.background = danger ? '#fef2f2' : `${primary}12`
          ;(e.currentTarget as HTMLElement).style.borderColor = danger ? '#fca5a5' : primary
        }
      }}
      onMouseLeave={e => {
        if (!disabled) {
          (e.currentTarget as HTMLElement).style.background = active ? `${primary}15` : '#fff'
          ;(e.currentTarget as HTMLElement).style.borderColor = danger ? '#fca5a5' : customTheme ? `${primary}40` : '#d1d5db'
        }
      }}
    >
      {icon && <BtnIcon name={icon} color={iconColor} />}
      {!isMobile && <span className="css-btn-label">{label}</span>}
    </button>
  )
}

// ── Status badge (mirrors BSS FormStatus) ─────────────────────────────────────
const STATUS_COLORS: Record<string, { bg: string; color: string }> = {
  danger: { bg: '#fef2f2', color: '#dc2626' },
  warning: { bg: '#fffbeb', color: '#b45309' },
  info: { bg: '#eff6ff', color: '#1d4ed8' },
  success: { bg: '#f0fdf4', color: '#16a34a' },
}

function StatusBadge({ status }: { status: FormStatus }) {
  const { bg, color } = STATUS_COLORS[status.color ?? 'danger'] ?? STATUS_COLORS.danger
  return (
    <span style={{
      fontSize: 11, fontWeight: 600,
      padding: '2px 9px', borderRadius: 20,
      background: bg, color,
      flexShrink: 0, whiteSpace: 'nowrap',
    }}>
      {status.caption}
    </span>
  )
}

// ── File badge helper ─────────────────────────────────────────────────────────
function fileBadge(file?: File, filename?: string) {
  const type = file?.type ?? ''
  const name = filename ?? ''
  const sty: React.CSSProperties = {
    fontSize: 11, padding: '1px 7px', borderRadius: 4,
    color: '#fff', flexShrink: 0, whiteSpace: 'nowrap',
  }
  if (type.includes('pdf') || name.endsWith('.pdf'))
    return <span style={{ ...sty, background: '#3b82f6' }}>PDF</span>
  if (type.includes('text') || name.endsWith('.txt'))
    return <span style={{ ...sty, background: '#22c55e' }}>TXT</span>
  if (type.includes('image') || /\.(png|jpe?g|gif|webp|svg)$/i.test(name))
    return <span style={{ ...sty, background: '#a855f7' }}>IMG</span>
  return <span style={{ ...sty, background: '#9ca3af' }}>FILE</span>
}

interface FormToolbarProps {
  onSearch?: () => void
  onListView?: () => void
  onNew?: () => void | Promise<void>   // called BEFORE svc.newForm() — used to release record locks
  lockedByOther?: string               // username holding the lock — disables all write buttons
  canPrev?: boolean
  canNext?: boolean
  navIdx?: number
  navTotal?: number
  onPrev?: () => void
  onNext?: () => void
}

export default function FormToolbar({
  onSearch, onListView, onNew, lockedByOther, canPrev, canNext, navIdx, navTotal, onPrev, onNext,
}: FormToolbarProps) {
  const svc = useFormState()

  // ── Print state ───────────────────────────────────────────────────────────
  const [printOpen, setPrintOpen]   = useState(false)
  const [printUrl, setPrintUrl]     = useState<string | null>(null)
  // Server-side report generation can take a few seconds — show progress meanwhile
  const [printing, setPrinting]     = useState<{ label: string } | null>(null)
  // "Always open print in a new tab" (remembered per browser)
  const [printInTab, setPrintInTab] = useState<boolean>(() => {
    try { return localStorage.getItem('css-print-new-tab') === '1' } catch { return false }
  })
  const togglePrintInTab = (v: boolean) => {
    setPrintInTab(v)
    try { localStorage.setItem('css-print-new-tab', v ? '1' : '0') } catch { /* private mode */ }
  }
  // A blob URL shown in another tab must outlive the modal (the tab's PDF viewer
  // still needs it for Download / Print) — free it later instead of on close.
  const releaseLater = (url: string) => window.setTimeout(() => URL.revokeObjectURL(url), 30 * 60_000)
  const openUrlInTab = (url: string) => {
    const w = window.open(url, '_blank')
    if (!w) { toast.error('Pop-up blocked — allow pop-ups for this site'); return false }
    releaseLater(url)
    return true
  }
  const printLabel = (path: string) =>
    String(path ?? '').replace(/\\/g, '/').split('/').pop()?.replace(/\.frx$/i, '') || 'Report'
  const [printReports, setPrintReports] = useState<{ path: string; label: string }[]>([])

  // ── Button shortcuts (Alt+key) ────────────────────────────────────────────
  // Alt+N New · Alt+S Save & New · Alt+D Delete · Alt+K Cancel record · Alt+L List View
  // (Search keeps F3 / Ctrl+F below). A key only works while its button is on screen AND
  // enabled — kbRef is refreshed on every render from the same conditions as the JSX.
  // Alt+C is taken by the Calculator, so Cancel uses Alt+K.
  const kbRef = useRef<Record<string, (() => void) | null>>({})
  const tbRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onAlt = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      const fn = kbRef.current[e.code]
      if (!fn) return                      // button hidden / disabled → leave the key alone
      // Open tabs stay mounted (hidden): only the toolbar that is really on screen may react,
      // and only while its own button is rendered and enabled.
      const btn = tbRef.current?.querySelector<HTMLButtonElement>(`button[data-kb="Alt+${e.code.replace('Key', '')}"]`)
      if (!btn || btn.disabled || btn.getClientRects().length === 0) return
      e.preventDefault(); e.stopPropagation()
      fn()
    }
    window.addEventListener('keydown', onAlt, true)
    return () => window.removeEventListener('keydown', onAlt, true)
  }, [])

  // ── Keyboard shortcuts ────────────────────────────────────────────────────
  // F3 or Ctrl+F → Search (when search is enabled and no input/textarea focused)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // only the toolbar on screen, and only while its Search button is shown and enabled
      const sb = tbRef.current?.querySelector<HTMLButtonElement>('button[data-kb="F3"]')
      if (!sb || sb.disabled || sb.getClientRects().length === 0) return
      const tag = (document.activeElement as HTMLElement)?.tagName?.toLowerCase()
      const isEditing = tag === 'input' || tag === 'textarea' || (document.activeElement as HTMLElement)?.isContentEditable
      if (e.key === 'F3' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        // F3: always trigger search (even if editing — mirrors browser find)
        if (svc.enableSearch && svc.permCanView && onSearch) {
          e.preventDefault()
          onSearch()
        }
      } else if (e.key === 'f' && e.ctrlKey && !e.altKey && !e.metaKey && !isEditing) {
        // Ctrl+F: trigger search only when not editing a field
        if (svc.enableSearch && svc.permCanView && onSearch) {
          e.preventDefault()
          onSearch()
        }
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onSearch, svc.enableSearch, svc.permCanView])

  // Fetch available print reports on mount, filter by appName + formName
  useEffect(() => {
    const appName  = svc.appName ?? ''
    const formName = (svc.schema?.name ?? '').trim()
    if (!appName || !formName) return
    // Server-side route filters by appName + formName and returns { path, label }[]
    apiInstance.get(`/api/app-users/${appName}/forms/${formName}/prints`)
      .then(res => {
        const items: { path: string; label: string }[] = res.data?.reports ?? []
        setPrintReports(items)
      })
      .catch(() => { /* silently ignore — print button won't appear */ })
      .finally(() => setPrintsLoaded(true))
  }, [svc.appName, svc.schema?.name])
  const [printsLoaded, setPrintsLoaded] = useState(false)

  // chatbot "print APAY/5": the chatbot opens the record and leaves window.__cssPrintNext = { screen, recid, at };
  // once that record is loaded here, its first print (design first, else FastReport) runs — same as the Print menu
  useEffect(() => {
    const w = window as any, p = w.__cssPrintNext
    if (!p || svc.recid <= 0 || !printsLoaded) return
    if (Date.now() - p.at > 60000) { delete w.__cssPrintNext; return }
    if (String(p.recid) !== String(svc.recid) || String(p.screen).toLowerCase() !== (svc.schema?.name ?? '').trim().toLowerCase()) return
    delete w.__cssPrintNext
    const first = getPrintDesigns(svc).map(d => `${DESIGN_PREFIX}${d.id}`)[0] ?? (svc.enablePrint ? printReports[0]?.path : undefined)
    if (!first) { toast.error('No print is set up for this screen.'); return }
    void handlePrint(first)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svc.recid, printsLoaded, printReports])

  // ── Attachment state ──────────────────────────────────────────────────────
  const [attachOpen,    setAttachOpen]    = useState(false)
  const [attachFiles,   setAttachFiles]   = useState<any[]>([])
  const [attachLoading, setAttachLoading] = useState(false)

  // ── Helpers: locally-staged (not-yet-uploaded) attachments ────────────────
  // svc.attachments is the canonical staging store, shared with scheme
  // helpers (e.g. attachment(prefix) from a button onClick). Any entry
  // with `file` set and `exists === false` is a pending upload.
  const stagedFromService = (): any[] =>
    (svc.attachments ?? []).filter((a: any) => a.file && !a.exists)

  // ── Handlers ──────────────────────────────────────────────────────────────
  const handleNew = async () => {
    if (lockedByOther) return  // record locked by another user
    if (svc.modified && !window.confirm('Unsaved changes will be lost. Continue?')) return
    if (onNew) await onNew()
    await svc.newForm()
    if (svc.formMode === 'list') svc.setFormMode('page')
    toast.success('New record')
  }

  // ── Upload pending attachments (files attached before save on a new record) ──
  // Called automatically after saveForm() / saveClearForm() succeeds.
  // Reads from svc.attachments by default — covers both files staged through
  // the dialog (which writes back to svc.attachments on Submit) and files
  // staged via the scheme `attachment(prefix)` helper.
  // Accepts an explicit `fromList` for cases where svc.attachments was
  // already cleared by a sibling call (e.g. saveClearForm → newForm()).
  // recid passed explicitly from the save call's return value.
  const uploadPendingAttachments = async (recid: number, fromList?: any[]) => {
    const pending = fromList ?? stagedFromService()
    if (!pending.length || recid <= 0) return
    try {
      const name = svc.schema?.name?.trim() ?? ''
      const base = `/api/app-users/${svc.appName}/forms/${name}/${recid}/attachments`
      const form = new FormData()
      pending.forEach((f: any) => form.append('files', f.file, f.filename))
      await apiInstance.post(base, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
      // Mark uploaded entries as exists=true (and drop the File reference) so
      // they don't get re-uploaded on the next save. Skip if fromList was
      // passed — in that case svc.attachments has already been reset.
      if (!fromList) {
        const uploadedNames = new Set(pending.map((p: any) => p.filename))
        svc.setAttachments(
          (svc.attachments ?? []).map((a: any) =>
            uploadedNames.has(a.filename)
              ? { ...a, file: null, exists: true, status: 'done' }
              : a
          )
        )
      }
      toast.success(`${pending.length} attachment${pending.length > 1 ? 's' : ''} uploaded`)
    } catch (e: any) {
      toast.error('Attachment upload failed: ' + e.message)
    }
  }

  // Capture field changes for audit log before save
  const captureAuditChanges = () => {
    if (!svc.schema?.auditLog) return []
    const orig = (svc as any).originalValues ?? {}
    const curr = (svc as any).values ?? {}
    const changes: any[] = []

    // Extract display string from a field value — handles Select option objects,
    // arrays (grids), and plain primitives
    const toDisplay = (v: any): string => {
      if (v === null || v === undefined) return ''
      // Select field stores { value: FK, label: 'Display' } or { value: FK, [COL]: '...' }
      if (typeof v === 'object' && !Array.isArray(v)) {
        // try common display keys in order
        const display = v.label ?? v.displayValue ?? v.display ?? v.name ?? v.caption
        if (display !== undefined) return String(display)
        // fallback: use the FK value key
        if ('value' in v) return String(v.value ?? '')
        return ''
      }
      if (Array.isArray(v)) return ''  // skip grid arrays
      return String(v)
    }

    try {
      const fields = svc.schema?.documents
        ?.filter((d: any) => !d.asGrid)
        .flatMap((d: any) => d.fields ?? []) ?? []

      for (const field of fields) {
        const name = field.name
        if (!name || !field.saveControl) continue
        const oldVal = toDisplay(orig[name])
        const newVal = toDisplay(curr[name])
        if (oldVal !== newVal) {
          changes.push({
            fieldname:    name,
            fieldcaption: field.caption || name,
            oldvalue:     oldVal,
            newvalue:     newVal,
          })
        }
      }
    } catch(e) { console.error('[audit] capture error', e) }
    return changes
  }

  const handleSave = async () => {
    try {
      const changes = captureAuditChanges()
      const newRecid = await toast.promise(svc.saveForm(), {
        loading: 'Saving...', success: 'Saved', error: (e: any) => e.message,
      })
      await uploadPendingAttachments(Number(newRecid ?? 0))
      const savedRecid = Number(newRecid ?? svc.recid ?? 0)
      if (savedRecid > 0) {
        // audit log: written by the form service on every save (Save, Save & New, scripts)
        // DPDP: log edit of PII fields — capture independently of auditLog flag
        const piiFields = dpdpService.getPIIFields(svc.schema)
        if (piiFields.length > 0) {
          // Re-capture changes if auditLog was off (captureAuditChanges returns [] in that case)
          const dpdpChanges = changes.length > 0 ? changes : (() => {
            const orig = (svc as any).originalValues ?? {}
            const curr = (svc as any).values ?? {}
            const allFields = (svc.schema?.documents ?? [])
              .filter((d: any) => !d.asGrid)
              .flatMap((d: any) => d.fields ?? [])
              .filter((f: any) => piiFields.includes(f.name))
            return allFields
              .filter((f: any) => {
                const ov = orig[f.name]; const nv = curr[f.name]
                const toStr = (v: any) => v && typeof v === 'object' ? (v.label ?? v.value ?? '') : String(v ?? '')
                return toStr(ov) !== toStr(nv)
              })
              .map((f: any) => ({ fieldname: f.name, fieldcaption: f.caption || f.name }))
          })()
          const changedPII = dpdpChanges.filter((c: any) => piiFields.includes(c.fieldname)).map((c: any) => c.fieldname)
          dpdpService.logEdit(svc.schema, savedRecid, changedPII)
        }
      }
    } catch { }
  }

  const handleSaveAndNew = async () => {
    try {
      // Snapshot pending attachments BEFORE saveClearForm runs.
      // saveClearForm internally calls newForm() which resets svc.attachments
      // to [], so any files staged on the new record (via the dialog or via
      // scheme `attachment()`) would be lost before uploadPendingAttachments
      // could read them.
      const pendingSnapshot = stagedFromService()

      const savedData: any = await toast.promise(svc.saveClearForm(), {
        loading: 'Saving...', success: 'Saved — new record ready', error: (e: any) => e.message,
      })
      // savedData now includes res.data.data from the server (id + recid),
      // merged in by saveClearForm. Try the master-table-id field first
      // (matches BSS convention `${tableName}id`), then recid, then id.
      const masterKey = svc.schema?.name?.trim()
      const rid = savedData?.[`${masterKey}id`] ?? savedData?.recid ?? savedData?.id ?? 0
      // Pass the snapshot explicitly — svc.attachments is now empty.
      await uploadPendingAttachments(Number(rid), pendingSnapshot)
      if (svc.formMode === 'list') svc.setFormMode('page')
    } catch { }
  }

  const handleDelete = async () => {
    if (!window.confirm('Delete this record?')) return
    try {
      const deleteRecid = svc.recid
      await toast.promise(svc.deleteForm(), {
        loading: 'Deleting...', success: 'Deleted', error: (e: any) => e.message,
      })
      dpdpService.logDelete(svc.schema, deleteRecid)
    } catch { }
  }

  const handleCancelRecord = async () => {
    if (!window.confirm('Cancel this record?\n\nIt stays in the system marked CANCELLED (read-only), and the entries it posted are cancelled too. This cannot be undone here.')) return
    try {
      await toast.promise(svc.cancelRecord(), { loading: 'Cancelling...', success: 'Record cancelled', error: (e: any) => e.message })
    } catch { }
  }

  const handlePrint = async (name: string) => {
    // Visual print design (css-dev → Print tab): same preview as FastReport —
    // iframe in the modal, or a new tab ("Always open in new tab" / ↗ button)
    const design = name.startsWith(DESIGN_PREFIX) ? findPrintDesign(svc, name) : null
    if (name.startsWith(DESIGN_PREFIX) && !design) { toast.error('Print design not found'); return }
    if (printing) return                                   // one print at a time
    // New-tab mode: open the tab NOW, inside the click. Browsers block window.open()
    // after an await (report generation can take seconds), so we fill it in later.
    let tab: Window | null = null
    if (printInTab) {
      tab = window.open('', '_blank')
      if (tab) {
        tab.document.title = 'Preparing print…'
        tab.document.body.innerHTML = '<div style="font:14px Arial,sans-serif;color:#374151;display:flex;height:90vh;align-items:center;justify-content:center">🖨️ Preparing print…</div>'
      } else {
        toast('Pop-up blocked — showing the preview here instead', { icon: 'ℹ️' })
      }
    }
    setPrinting({ label: design ? (design.caption || design.name) : printLabel(name) })
    try {
      const url = design
        ? URL.createObjectURL(new Blob([await buildDesignHtml(svc, design, { showClose: !!tab })], { type: 'text/html;charset=utf-8' }))
        : await svc.print(name, false)
      if (tab && !tab.closed) { tab.location.href = url; releaseLater(url) }
      else { setPrintUrl(url); setPrintOpen(true) }
    } catch (e: any) {
      toast.error(e.message)
      if (tab && !tab.closed) tab.close()
    } finally {
      setPrinting(null)
    }
  }

  // Base URL for this record's attachments
  const attachBase = () => {
    const name = svc.schema?.name?.trim() ?? ''
    return `/api/app-users/${svc.appName}/forms/${name}/${svc.recid}/attachments`
  }

  // ── 📄 Fill from invoice: Claude reads the picked bill / invoice and fills this new entry (form/service/invoiceFill.ts) ──
  const aiFileRef = useRef<HTMLInputElement>(null)
  const [aiFilling, setAiFilling] = useState(false)
  const handleAiFill = async (file?: File | null) => {
    if (!file || aiFilling) return
    if (!['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) { toast.error('Pick a PDF or a photo (PNG, JPG, WEBP)'); return }
    if (file.size > 8 * 1024 * 1024) { toast.error('The file is larger than 8 MB'); return }
    setAiFilling(true)
    const tid = toast.loading(`Reading ${file.name}…`)
    try {
      const r = await fillFromInvoice(svc, file)
      toast.dismiss(tid)
      toast.success(`Filled from ${file.name} — check and save:\n${r.filled.join('\n') || 'nothing found'}`, { duration: 9000, style: { whiteSpace: 'pre-line', maxWidth: 460 } })
      const warn = [...r.warnings, ...r.missed.map(m => 'Not filled — ' + m), ...(r.notes ? [r.notes] : [])]
      if (warn.length) toast.error(warn.join('\n'), { duration: 12000, style: { whiteSpace: 'pre-line', maxWidth: 460 } })
    } catch (e: any) {
      toast.dismiss(tid)
      toast.error('Could not read the invoice: ' + (e?.response?.data?.message || e?.message || 'unknown error'))
    } finally { setAiFilling(false) }
  }

  const handleAttachmentOpen = async () => {
    setAttachOpen(true)
    if (svc.recid > 0) {
      // Saved record — load from server, then merge with any locally-staged
      // files (e.g. added via scheme `attachment(prefix)` after openForm).
      setAttachLoading(true)
      try {
        const res = await apiInstance.get(attachBase())
        const serverFiles = (res.data?.files ?? []).map((f: any) => ({
          uid:      f.filename,
          filename: f.filename,
          size:     f.size,
          url:      f.url,
          exists:   true,
          status:   'done',
          file:     null,
        }))
        const serverNames = new Set(serverFiles.map((f: any) => f.filename))
        const staged = stagedFromService().filter((f: any) => !serverNames.has(f.filename))
        setAttachFiles([...serverFiles, ...staged])
      } catch {
        // On fetch failure still surface anything staged locally
        setAttachFiles(stagedFromService())
      } finally {
        setAttachLoading(false)
      }
    } else {
      // New record — show whatever's staged in svc.attachments (covers both
      // dialog-Submit-staged files and scheme-action-staged files)
      setAttachFiles([...(svc.attachments ?? [])])
    }
  }

  // ── Scheme-action: print({ printName, silent }) ───────────────────────────
  // Service raises _printRequest with a fresh seq; this effect consumes it once
  // per seq change. silent=true → load PDF in a hidden iframe and trigger the
  // browser's native print dialog. silent=false → open the existing modal.
  const lastPrintSeqRef = useRef(0)
  useEffect(() => {
    const req = svc._printRequest
    if (!req || req.seq === lastPrintSeqRef.current) return
    lastPrintSeqRef.current = req.seq

    const mode = req.mode ?? (req.silent ? 'silent' : 'preview')
    // New tab: open it now (the click that ran the action still counts as a user gesture);
    // if the browser blocks it, fall back to the preview window.
    let tab: Window | null = null
    if (mode === 'tab') {
      tab = window.open('', '_blank')
      if (tab) {
        tab.document.title = 'Preparing print…'
        tab.document.body.innerHTML = '<div style="font:14px Arial,sans-serif;color:#374151;display:flex;height:90vh;align-items:center;justify-content:center">🖨️ Preparing print…</div>'
      } else toast('Pop-up blocked — showing the preview here instead', { icon: 'ℹ️' })
    }
    const show = (url: string) => {
      if (tab && !tab.closed) { tab.location.href = url; releaseLater(url) }
      else { setPrintUrl(url); setPrintOpen(true) }
    }

    // Visual print design (design:<name>, or a bare name that matches a design)
    const _design = findPrintDesign(svc, req.printName)
    if (_design) {
      if (mode === 'silent') {
        printDesign(svc, _design, true)
          .then(ok => { if (!ok) toast.error('Print failed') })
          .catch((e: any) => toast.error(e?.message || 'Print failed'))
      } else {
        setPrinting({ label: _design.caption || _design.name })
        buildDesignHtml(svc, _design, { showClose: !!tab })
          .then(html => show(URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))))
          .catch((e: any) => { toast.error(e?.message || 'Print failed'); if (tab && !tab.closed) tab.close() })
          .finally(() => setPrinting(null))
      }
      return
    }

    ;(async () => {
      setPrinting({ label: printLabel(req.printName) })
      try {
        const url = await svc.print(req.printName, mode === 'silent')
        if (mode === 'silent') {
          // Silent print: hidden iframe + window.print(). Keep iframe alive
          // long enough for the user to interact with the print dialog.
          const iframe = document.createElement('iframe')
          iframe.style.position = 'fixed'
          iframe.style.right = '-9999px'
          iframe.style.bottom = '-9999px'
          iframe.style.width = '0'
          iframe.style.height = '0'
          iframe.style.border = '0'
          iframe.src = url
          document.body.appendChild(iframe)
          iframe.onload = () => {
            try { iframe.contentWindow?.focus(); iframe.contentWindow?.print() }
            catch (e) { console.warn('[silent print]', e) }
          }
          // Cleanup: revoke the blob URL and remove the iframe after the
          // print dialog has had time to read it. 60s is a safe upper bound.
          setTimeout(() => {
            URL.revokeObjectURL(url)
            iframe.remove()
          }, 60_000)
        } else {
          show(url)
        }
      } catch (e: any) {
        toast.error(e?.message ?? 'Print failed')
        if (tab && !tab.closed) tab.close()
      } finally {
        setPrinting(null)
      }
    })()
  }, [svc._printRequest?.seq])

  const handleAttachmentSubmit = async () => {
    const newFiles = attachFiles.filter((f: any) => f.file && !f.exists)

    if (svc.recid > 0) {
      // Saved record — upload immediately
      if (newFiles.length > 0) {
        setAttachLoading(true)
        try {
          const form = new FormData()
          newFiles.forEach((f: any) => form.append('files', f.file, f.filename))
          await apiInstance.post(attachBase(), form, {
            headers: { 'Content-Type': 'multipart/form-data' },
          })
          // Drop just-uploaded entries from svc.attachments staging so they
          // don't get re-uploaded on a later save.
          const uploadedNames = new Set(newFiles.map((f: any) => f.filename))
          svc.setAttachments(
            (svc.attachments ?? []).filter((a: any) => !uploadedNames.has(a.filename))
          )
          toast.success(`${newFiles.length} file${newFiles.length > 1 ? 's' : ''} uploaded`)
        } catch (e: any) {
          toast.error('Upload failed: ' + e.message)
          setAttachLoading(false)
          return
        }
        setAttachLoading(false)
      }
    } else {
      // New record — stage files in svc.attachments; uploadPendingAttachments
      // (called after the next saveForm) will read from there.
      svc.setAttachments([...attachFiles])
      if (newFiles.length > 0) {
        toast(`${newFiles.length} file${newFiles.length > 1 ? 's' : ''} staged — will upload when record is saved`, {
          icon: '📎',
        })
      }
    }
    setAttachOpen(false)
  }

  const handleAttachDelete = async (f: any) => {
    if (f.exists && svc.recid > 0) {
      try {
        await apiInstance.delete(`${attachBase()}/${encodeURIComponent(f.filename)}`)
      } catch (e: any) { toast.error('Delete failed: ' + e.message); return }
    }
    setAttachFiles(prev => prev.filter(x => x.uid !== f.uid))
    // Also drop from the shared staging store if it's a not-yet-uploaded file.
    if (!f.exists) {
      svc.setAttachments(
        (svc.attachments ?? []).filter((a: any) =>
          a.filename !== f.filename && a.uid !== f.uid
        )
      )
    }
  }

  const handleFileDrop = (droppedFiles: FileList | null) => {
    if (!droppedFiles) return
    const newFiles = Array.from(droppedFiles).map(file => ({
      uid:      Math.random().toString(36).slice(2),
      filename: file.name,
      size:     file.size,
      file,
      exists:   false,
      status:   'done',
    }))
    setAttachFiles(prev => {
      const updated = [...prev, ...newFiles]
      // Mirror into svc.attachments immediately so uploadPendingAttachments
      // catches the files even if the user closes the modal without clicking
      // its Save button. Filename-dedupe so server-loaded entries aren't
      // duplicated by the merge.
      const stagedNew = updated.filter(f => f.file && !f.exists)
      const stagedNames = new Set(stagedNew.map(f => f.filename))
      const others = (svc.attachments ?? []).filter((a: any) =>
        // keep server entries (exists=true) AND any locally-staged entries
        // whose filename isn't being replaced by this drop
        a.exists || !stagedNames.has(a.filename)
      )
      svc.setAttachments([...others, ...stagedNew])
      return updated
    })
  }

  const [auditOpen, setAuditOpen] = useState(false)
  const [dpdpOpen,  setDpdpOpen]  = useState(false)
  const schema = svc.schema

  // ── Record badge ──────────────────────────────────────────────────────────
  const recBadge = (() => {
    if (svc.isNew) return { label: 'NEW', bg: '#dcfce7', color: '#16a34a' }
    if (svc.isCancelled) return { label: 'CANCELLED', bg: '#fee2e2', color: '#b91c1c' }
    // a read-only form can't be saved, so "Unsaved" would be misleading there
    if (svc.readonly) return { label: 'Read Only', bg: '#fef3c7', color: '#b45309' }
    if (svc.modified) return { label: 'Unsaved', bg: '#fff7ed', color: '#ea580c' }
    return null
  })()

  const statusBadges = Object.values(svc.status).filter(s => !s.name.startsWith('__'))
  

  const isMobile = window.innerWidth <= 900

  const toggleListView = () => {
    onListView?.()
    svc.setFormMode(svc.formMode === 'page' ? 'list' : 'page')
  }
  // Same visible + enabled conditions as the buttons below. List mode hides the whole row.
  kbRef.current = svc.formMode === 'list' ? {} : {
    KeyN: svc.enableNew && !lockedByOther && svc.permCanNew ? handleNew : null,
    KeyS: svc.enableSave && svc.isNew && svc.permCanNew && svc.canSave && !svc.isSaving && !lockedByOther ? handleSaveAndNew : null,
    KeyD: svc.enableDelete && svc.permCanDelete && !svc.isCancelled && svc.canDelete && !svc.isDeleting && !lockedByOther ? handleDelete : null,
    KeyK: !!(schema as any).allowCancel && !svc.isNew && !svc.isCancelled && svc.permCanEdit && svc.canCancel && !svc.isCancelling && !lockedByOther ? handleCancelRecord : null,
    KeyL: svc.enableListView && svc.permCanView ? toggleListView : null,
  }

  return (
    <>
      {/* ── Toolbar row ── */}
      <div ref={tbRef} className="css-form-toolbar" style={{
        display: 'flex', alignItems: 'center',
        flexWrap: isMobile ? 'nowrap' : 'wrap',
        padding: isMobile ? '0 6px' : '0 16px',
        background: '#fff', borderBottom: '1px solid #e5e7eb',
        flexShrink: 0, gap: isMobile ? 3 : 6,
        minHeight: isMobile ? 40 : 46, overflowX: 'auto',
      }}>

        {/* Title — hidden on mobile */}
        {!isMobile && (
          <span className="css-toolbar-title" style={{ fontSize: 15, fontWeight: 700, color: '#111', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6 }}>
            {(schema as any).captionIcon && (
              <span style={{ color: getPrimary(), fontSize: 16, lineHeight: 1, flexShrink: 0 }}>{(schema as any).captionIcon}</span>
            )}
            {schema.caption}
          </span>
        )}

        {/* Record badge */}
        {recBadge && (
          <span style={{
            fontSize: 11, fontWeight: 600, padding: '2px 9px', borderRadius: 20,
            background: recBadge.bg, color: recBadge.color, flexShrink: 0,
          }}>
            {recBadge.label}
          </span>
        )}

        {/* Save-locked / delete-locked badges */}
        {svc.status['__savecontrol__'] && <StatusBadge status={svc.status['__savecontrol__']} />}
        {svc.status['__deletecontrol__'] && <StatusBadge status={svc.status['__deletecontrol__']} />}

        {/* User-set status badges */}
        {statusBadges.map(s => <StatusBadge key={s.name} status={s} />)}

        {/* Spacer — hidden on mobile */}
        {!isMobile && <div className="css-toolbar-spacer" style={{ flex: 1 }} />}

        {/* Prev / Next navigation */}
        {typeof navTotal === 'number' && navTotal > 0 && !svc.isNew && svc.formMode === 'page' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginRight: 4 }}>
            <button
              onClick={onPrev} disabled={!canPrev}
              title="Previous record"
              style={{
                width: 28, height: 28, borderRadius: 5, border: '1px solid #d1d5db',
                background: '#fff', cursor: canPrev ? 'pointer' : 'not-allowed',
                color: canPrev ? '#374151' : '#d1d5db', fontSize: 14, lineHeight: 1,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                transition: 'all .12s', flexShrink: 0,
              }}
              onMouseEnter={e => {
                if (canPrev) {
                  (e.currentTarget as HTMLElement).style.background = `${getPrimary()}12`
                    ; (e.currentTarget as HTMLElement).style.borderColor = getPrimary()
                }
              }}
              onMouseLeave={e => {
                (e.currentTarget as HTMLElement).style.background = '#fff'
                  ; (e.currentTarget as HTMLElement).style.borderColor = '#d1d5db'
              }}
            >‹</button>
            <span style={{
              fontSize: 11, color: '#6b7280', fontFamily: 'Outfit, sans-serif',
              minWidth: 44, textAlign: 'center', userSelect: 'none',
            }}>
              {(navIdx ?? 0) + 1} / {navTotal}
            </span>
            <button
              onClick={onNext} disabled={!canNext}
              title="Next record"
              style={{
                width: 28, height: 28, borderRadius: 5, border: '1px solid #d1d5db',
                background: '#fff', cursor: canNext ? 'pointer' : 'not-allowed',
                color: canNext ? '#374151' : '#d1d5db', fontSize: 14, lineHeight: 1,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                transition: 'all .12s', flexShrink: 0,
              }}
              onMouseEnter={e => {
                if (canNext) {
                  (e.currentTarget as HTMLElement).style.background = `${getPrimary()}12`
                    ; (e.currentTarget as HTMLElement).style.borderColor = getPrimary()
                }
              }}
              onMouseLeave={e => {
                (e.currentTarget as HTMLElement).style.background = '#fff'
                  ; (e.currentTarget as HTMLElement).style.borderColor = '#d1d5db'
              }}
            >›</button>
          </div>
        )}

        {/* Action buttons — hidden in list mode (ListView has its own toolbar) */}
        {svc.formMode !== 'list' && <>
        {svc.enableNew && <Btn icon="new" label="New" shortcut="Alt+N" onClick={handleNew} disabled={!!lockedByOther || !svc.permCanNew} />}
        {/* View=false hides Search */}
        {svc.enableSearch && svc.permCanView && <Btn icon="search" label="Search" shortcut="F3" onClick={() => onSearch?.()} />}

        {svc.enableSave && (
          <>
            {/* Edit=false disables Save on loaded records; New=false disables Save on new records */}
            <Btn icon="save" label="Save" onClick={handleSave}
              disabled={!svc.canSave || svc.isSaving || !!lockedByOther
                || (!svc.isNew && !svc.permCanEdit)
                || (svc.isNew && !svc.permCanNew)}
              active={!lockedByOther && !!(svc.modified && svc.canSave)}
              data-form-save-btn />
            {svc.isNew && svc.permCanNew && (
              <Btn icon="savenew" label="Save & New" shortcut="Alt+S" onClick={handleSaveAndNew}
                disabled={!svc.canSave || svc.isSaving || !!lockedByOther || !svc.permCanNew}
                active={!lockedByOther && !!(svc.modified && svc.canSave)}
              />
            )}
          </>
        )}

        {(schema.buttons as any).showAiFill && svc.isNew && svc.permCanNew && (
          <>
            <input ref={aiFileRef} type="file" accept="application/pdf,image/png,image/jpeg,image/webp,image/gif" hidden
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; void handleAiFill(f) }} />
            <Btn icon="aifill" label={aiFilling ? 'Reading…' : 'Fill from invoice'} onClick={() => aiFileRef.current?.click()}
              disabled={aiFilling || !!lockedByOther} title="Pick a supplier's bill / invoice (PDF or photo); the AI fills this entry for you to check and save" />
          </>
        )}

        {schema.buttons.showAttachment && svc.enableAttachment && (
          <Btn
            icon="attach"
            label={(() => {
              const pendingCount = stagedFromService().length
              return pendingCount > 0 && svc.recid <= 0
                ? `Attachment (${pendingCount})`
                : 'Attachment'
            })()}
            onClick={handleAttachmentOpen}
          />
        )}

        {schema.buttons.showTask && svc.enableTask && (
          <TaskDropdown
            actions={schema.action.filter((a: any) => a.event === 12)}
            onSelect={(key: string) => {
              console.log(key)
              svc.runActionByKey(key)}}
          />
        )}

        {schema.auditLog && !svc.isNew && svc.recid > 0 && (
          <Btn icon="audit" label="Audit" onClick={() => setAuditOpen(true)} />
        )}
        {schema.dpdpAudit && !svc.isNew && svc.recid > 0 && (
          <Btn icon="dpdp" label="DPDP" onClick={() => setDpdpOpen(true)} />
        )}

        {!!(schema as any).allowCancel && !svc.isNew && !svc.isCancelled && svc.permCanEdit && (
          <Btn icon="cancel" label="Cancel" shortcut="Alt+K" onClick={handleCancelRecord}
            title={!svc.cancelControl ? 'Cancel is not allowed for this record (Cancel Expression)' : undefined}
            disabled={!svc.canCancel || svc.isCancelling || !!lockedByOther} danger />
        )}

        {/* cancelled record = audit trail of a cancelled transaction: no Delete */}
        {svc.enableDelete && svc.permCanDelete && !svc.isCancelled && (
          <Btn icon="delete" label="Delete" shortcut="Alt+D" onClick={handleDelete}
            disabled={!svc.canDelete || svc.isDeleting || !!lockedByOther} danger />
        )}

        {(() => {
          // Visual designs first, then FastReport (.frx) reports
          const designs = getPrintDesigns(svc).map(d => ({ path: `${DESIGN_PREFIX}${d.id}`, label: d.caption || d.name }))
          const all = [...designs, ...(svc.enablePrint ? printReports : [])]
          return all.length > 0 && (svc.enablePrint || designs.length > 0) ? (
            <PrintDropdown reports={all} onSelect={handlePrint} disabled={svc.recid <= 0 || !!printing} />
          ) : null
        })()}

        {svc.enableListView && svc.permCanView && (
          <Btn icon="listview" label="ListView" shortcut="Alt+L" onClick={toggleListView} />
        )}
        </>}
      </div>

      {/* ── Print progress (report is generated on the server) ── */}
      {printing && createPortal(<PrintProgress label={printing.label} />, document.body)}

      {/* ── PDF Preview modal — fullscreen with native browser PDF toolbar ── */}
      {printOpen && printUrl && createPortal(
        <div style={{
          position: 'fixed', inset: 0, zIndex: 99998,
          background: 'rgba(0,0,0,.6)',
          display: 'flex', flexDirection: 'column',
        }}>
          {/* Thin top bar: title + close only — PDF viewer has its own toolbar */}
          <div style={{
            height: 40, flexShrink: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '0 16px', background: '#1f2937',
          }}>
            <span style={{
              color: '#fff', fontWeight: 600, fontSize: 14,
              fontFamily: 'Outfit, sans-serif', letterSpacing: '.3px',
            }}>
              🖨️ Print Preview
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <label title="Next prints open directly in a new tab"
              style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'rgba(255,255,255,.8)', fontSize: 12,
                       fontFamily: 'Outfit, sans-serif', cursor: 'pointer', userSelect: 'none' }}>
              {/* Custom box: css-app's index.css sets appearance:none on inputs, so a native
                  checkbox shows no tick. Real input kept (visually hidden) for keyboard/a11y. */}
              <input type="checkbox" checked={printInTab} onChange={e => togglePrintInTab(e.target.checked)}
                style={{ position: 'absolute', opacity: 0, width: 1, height: 1, margin: 0, pointerEvents: 'none' }} />
              <span aria-hidden style={{
                width: 15, height: 15, borderRadius: 3, flexShrink: 0, display: 'inline-flex',
                alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, lineHeight: 1,
                border: `1.5px solid ${printInTab ? '#60a5fa' : 'rgba(255,255,255,.55)'}`,
                background: printInTab ? '#2563eb' : 'transparent', color: '#fff',
              }}>{printInTab ? '✓' : ''}</span>
              Always open in new tab
            </label>
            <button
              onClick={() => { if (openUrlInTab(printUrl)) { setPrintOpen(false); setPrintUrl(null) } }}
              title="Open this report in a new browser tab"
              style={{
                padding: '4px 14px', borderRadius: 6,
                border: '1px solid rgba(255,255,255,.25)',
                background: 'rgba(255,255,255,.08)', color: '#fff',
                cursor: 'pointer', fontSize: 12, fontFamily: 'Outfit, sans-serif',
              }}
              onMouseEnter={e => (e.currentTarget.style.background = 'rgba(37,99,235,.7)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'rgba(255,255,255,.08)')}
            >
              ↗ Open in new tab
            </button>
            <button
              onClick={() => { setPrintOpen(false); URL.revokeObjectURL(printUrl) }}
              style={{
                padding: '4px 14px', borderRadius: 6,
                border: '1px solid rgba(255,255,255,.25)',
                background: 'rgba(255,255,255,.08)', color: '#fff',
                cursor: 'pointer', fontSize: 12, fontFamily: 'Outfit, sans-serif',
              }}
              onMouseEnter={e => (e.currentTarget.style.background = 'rgba(220,38,38,.7)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'rgba(255,255,255,.08)')}
            >
              ✕ Close
            </button>
            </div>
          </div>

          {/* Full iframe — browser native PDF viewer with its own toolbar (page nav, zoom, download, print) */}
          <iframe
            src={printUrl}
            style={{ flex: 1, border: 'none', width: '100%', display: 'block' }}
            title="Print Preview"
          />
        </div>,
        document.body
      )}



      {/* ── Attachment modal ── */}
      {attachOpen && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 900,
          background: 'rgba(0,0,0,.5)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <div style={{
            width: '60vw', background: '#fff', borderRadius: 16,
            padding: 24, boxShadow: '0 24px 64px rgba(0,0,0,.35)',
            display: 'flex', flexDirection: 'column', gap: 12,
            maxHeight: '90vh', overflow: 'hidden',
          }}>

            {/* Title */}
            <div style={{ textAlign: 'center' }}>
              <p style={{ fontWeight: 700, fontSize: 16, color: '#111', margin: 0 }}>
                ATTACHMENTS
              </p>
              <p style={{ fontSize: 13, color: '#6b7280', margin: '4px 0 0' }}>
                {svc.recid > 0
                  ? `data/${svc.appName}/upload/${svc.schema.name.trim()}/${svc.recid}/`
                  : 'Save the record first to upload files'}
              </p>
            </div>

            <div style={{ display: 'flex', gap: 12, flex: 1, minHeight: 0 }}>

              {/* Drop zone */}
              <label
                style={{
                  flex: 1, border: '2px dashed #d1d5db', borderRadius: 10,
                  display: 'flex', flexDirection: 'column', alignItems: 'center',
                  justifyContent: 'center', gap: 8, padding: 24, cursor: 'pointer',
                  transition: 'border-color .15s',
                }}
                onDragOver={e => {
                  e.preventDefault()
                  e.currentTarget.style.borderColor = getPrimary()
                }}
                onDragLeave={e => e.currentTarget.style.borderColor = '#d1d5db'}
                onDrop={e => {
                  e.preventDefault()
                  e.currentTarget.style.borderColor = '#d1d5db'
                  handleFileDrop(e.dataTransfer.files)
                }}
              >
                <input
                  type="file" multiple style={{ display: 'none' }}
                  onChange={e => { handleFileDrop(e.target.files); e.target.value = '' }}
                />
                <span style={{ fontSize: 28 }}>☁️</span>
                <span style={{ fontSize: 13, color: '#6b7280' }}>
                  Drag & drop your files here
                </span>
                <span style={{ fontSize: 12, color: '#9ca3af' }}>OR</span>
                <span style={{
                  padding: '6px 16px', background: '#3b82f6', color: '#fff',
                  borderRadius: 8, fontSize: 13, fontFamily: 'Outfit, sans-serif',
                }}>Browse Files</span>
              </label>

              {/* File list */}
              <div style={{
                flex: 1, overflowY: 'auto', display: 'flex',
                flexDirection: 'column', gap: 6, maxHeight: '50vh',
              }}>
                {attachFiles.length === 0 && (
                  <p style={{
                    fontSize: 13, color: '#9ca3af',
                    textAlign: 'center', marginTop: 32,
                  }}>
                    No files added yet
                  </p>
                )}
                {attachFiles.map(f => (
                  <div key={f.uid} style={{
                    display: 'flex', alignItems: 'center', gap: 8,
                    background: '#f9fafb', padding: '6px 8px',
                    borderRadius: 6, boxShadow: '0 1px 2px rgba(0,0,0,.06)',
                  }}>
                    {fileBadge(f.file, f.filename)}
                    <span
                      title={f.exists ? 'Click to open' : f.filename}
                      onClick={() => {
                        if (!f.exists || !f.url) return
                        const token = sessionStorage.getItem('css-app-token') ?? ''
                        const url = f.url + (f.url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token)
                        window.open(url, '_blank', 'noopener')
                      }}
                      style={{
                        flex: 1, fontSize: 13, fontWeight: 500,
                        color: f.exists ? '#1d4ed8' : '#374151',
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        cursor: f.exists ? 'pointer' : 'default',
                        textDecoration: f.exists ? 'underline' : 'none',
                      }}>
                      {f.filename}
                    </span>
                    <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                      {f.exists && f.url && (
                        <button
                          title="Download"
                          onClick={() => {
                            const token = sessionStorage.getItem('css-app-token') ?? ''
                            const url = f.url + (f.url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token)
                            const a = document.createElement('a')
                            a.href = url; a.download = f.filename; a.click()
                          }}
                          style={{
                            width: 26, height: 26, borderRadius: '50%',
                            border: 'none', background: 'transparent',
                            cursor: 'pointer', display: 'flex',
                            alignItems: 'center', justifyContent: 'center',
                          }}
                          onMouseEnter={e => e.currentTarget.style.background = '#e5e7eb'}
                          onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
                            stroke="#16a34a" strokeWidth="2.2" strokeLinecap="round">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="7 10 12 15 17 10" />
                            <line x1="12" y1="15" x2="12" y2="3" />
                          </svg>
                        </button>
                      )}
                      <button
                        title="Remove"
                        onClick={() => handleAttachDelete(f)}
                        style={{
                          width: 26, height: 26, borderRadius: '50%',
                          border: 'none', background: 'transparent',
                          cursor: 'pointer', display: 'flex',
                          alignItems: 'center', justifyContent: 'center',
                        }}
                        onMouseEnter={e => e.currentTarget.style.background = '#fee2e2'}
                        onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none"
                          stroke="#dc2626" strokeWidth="2.2" strokeLinecap="round">
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6l-1 14H6L5 6" />
                          <path d="M10 11v6" /><path d="M14 11v6" />
                          <path d="M9 6V4h6v2" />
                        </svg>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Footer */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
              <button
                onClick={handleAttachmentSubmit}
                disabled={attachLoading}
                style={{
                  padding: '7px 20px', borderRadius: 6, border: 'none',
                  background: attachLoading ? '#86efac' : '#16a34a', color: '#fff',
                  fontSize: 13, fontWeight: 600,
                  cursor: attachLoading ? 'not-allowed' : 'pointer',
                  fontFamily: 'Outfit, sans-serif',
                }}
                onMouseEnter={e => { if (!attachLoading) e.currentTarget.style.background = '#15803d' }}
                onMouseLeave={e => { if (!attachLoading) e.currentTarget.style.background = '#16a34a' }}
              >{attachLoading ? 'Uploading…' : 'Save'}</button>
              <button
                onClick={() => setAttachOpen(false)}
                style={{
                  padding: '7px 20px', borderRadius: 6, border: '1px solid #d1d5db',
                  background: '#fff', color: '#374151', fontSize: 13,
                  fontWeight: 600, cursor: 'pointer', fontFamily: 'Outfit, sans-serif',
                }}
                onMouseEnter={e => e.currentTarget.style.background = '#f3f4f6'}
                onMouseLeave={e => e.currentTarget.style.background = '#fff'}
              >Cancel</button>
            </div>
          </div>
        </div>
      )}

      {auditOpen && (
        <AuditPanel
          open={auditOpen}
          onClose={() => setAuditOpen(false)}
          app={svc.appName ?? ''}
          formname={svc.schema?.name?.trim() ?? ''}
          caption={(svc.schema?.caption ?? svc.schema?.name ?? '').trim()}
          recid={svc.recid}
          recordInfo={{
            createdby: (svc as any).dbOriginal?.createdby ?? undefined, createdon: (svc as any).dbOriginal?.createdon ?? undefined,
            updateby:  (svc as any).dbOriginal?.updateby ?? undefined,  updateon:  (svc as any).dbOriginal?.updateon ?? undefined,
          }}
          apiInstance={apiInstance}
          primary={(appService as any).primary}
        />
      )}
      {dpdpOpen && (
        <DPDPAuditPanel
          open={dpdpOpen}
          onClose={() => setDpdpOpen(false)}
          app={svc.appName ?? ''}
          schema={svc.schema}
          recid={svc.recid}
          primary={(appService as any).primary}
        />
      )}
    </>
  )
}

// ── Print dropdown ────────────────────────────────────────────────────────────
// Styled identically to TaskDropdown — portal, SVG icons, same hover behaviour.
// reports: [{ path: "Finance/comp/company.frx", label: "company" }]
// ── PrintProgress — top progress bar + centred card while the report is generated ──
function PrintProgress({ label }: { label: string }) {
  const [secs, setSecs] = useState(0)
  useEffect(() => {
    const t0 = Date.now()
    const id = window.setInterval(() => setSecs(Math.floor((Date.now() - t0) / 1000)), 500)
    return () => window.clearInterval(id)
  }, [])
  const primary = getPrimary()
  const step = secs < 2 ? 'Collecting data…' : secs < 6 ? 'Generating report…' : 'Almost there…'
  return (
    <div role="status" aria-live="polite" style={{
      position: 'fixed', inset: 0, zIndex: 99997, background: 'rgba(15,23,42,.18)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'progress',
    }}>
      <style>{`
        @keyframes cssPrintBar { 0% { left:-40%; width:40% } 50% { width:55% } 100% { left:100%; width:40% } }
        @keyframes cssPrintSpin { to { transform: rotate(360deg) } }
      `}</style>
      {/* thin indeterminate bar at the very top */}
      <div style={{ position: 'fixed', top: 0, left: 0, right: 0, height: 3, overflow: 'hidden', background: 'rgba(255,255,255,.4)' }}>
        <div style={{ position: 'absolute', top: 0, height: '100%', background: primary, animation: 'cssPrintBar 1.2s ease-in-out infinite' }} />
      </div>
      <div style={{
        minWidth: 280, maxWidth: 360, padding: '18px 22px', borderRadius: 12, background: '#fff',
        boxShadow: '0 12px 40px rgba(15,23,42,.25)', display: 'flex', gap: 14, alignItems: 'center',
        fontFamily: 'Outfit, sans-serif',
      }}>
        <div style={{
          width: 30, height: 30, flexShrink: 0, borderRadius: '50%',
          border: '3px solid #e5e7eb', borderTopColor: primary, animation: 'cssPrintSpin .8s linear infinite',
        }} />
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: '#111827' }}>🖨️ Preparing print…</div>
          <div style={{ fontSize: 12, color: '#374151', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</div>
          <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4 }}>
            {step} {secs > 0 && <span>· {secs}s</span>}
            {secs >= 15 && <div style={{ marginTop: 2 }}>Large reports can take longer — please wait.</div>}
          </div>
        </div>
      </div>
    </div>
  )
}

function PrintDropdown({ reports, onSelect, disabled }: {
  reports: { path: string; label: string }[]
  onSelect: (path: string) => void
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const [pos,  setPos]  = useState<DOMRect | null>(null)
  const triggerRef  = useRef<HTMLDivElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const primary = getPrimary()

  const toggle = () => {
    if (!open && triggerRef.current) setPos(triggerRef.current.getBoundingClientRect())
    setOpen(o => !o)
  }

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      const t = e.target as Node
      if (!triggerRef.current?.contains(t) && !dropdownRef.current?.contains(t)) setOpen(false)
    }
    document.addEventListener('click', handler)
    return () => document.removeEventListener('click', handler)
  }, [open])

  const triggerStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 5,
    padding: '5px 13px', borderRadius: 5,
    border: '1px solid #d1d5db', background: '#fff',
    color: '#374151', fontSize: 12, fontWeight: 500,
    cursor: disabled ? 'not-allowed' : 'pointer',
    fontFamily: 'Outfit, sans-serif',
    whiteSpace: 'nowrap', transition: 'all .12s',
    userSelect: 'none', opacity: disabled ? 0.5 : 1,
  }

  // ── Printer SVG icon (trigger) ────────────────────────────────────────────
  const PrinterIcon = () => (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none"
      stroke={primary} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="6 9 6 2 18 2 18 9" />
      <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
      <rect x="6" y="14" width="12" height="8" />
    </svg>
  )

  // ── File icon (dropdown item) ─────────────────────────────────────────────
  const FileIcon = ({ color }: { color: string }) => (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none"
      stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
      style={{ flexShrink: 0 }}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </svg>
  )

  // ── Single report — plain button, no dropdown ─────────────────────────────
  if (reports.length === 1) {
    return (
      <div style={{ display: 'inline-block' }}>
        <button
          disabled={disabled}
          onClick={() => onSelect(reports[0].path)}
          style={triggerStyle}
          onMouseEnter={e => {
            if (disabled) return
            e.currentTarget.style.background = `${primary}12`
            e.currentTarget.style.borderColor = primary
          }}
          onMouseLeave={e => {
            e.currentTarget.style.background = '#fff'
            e.currentTarget.style.borderColor = '#d1d5db'
          }}
        >
          <PrinterIcon />
          {reports[0].label}
        </button>
      </div>
    )
  }

  // ── Multiple reports — dropdown via portal ────────────────────────────────
  return (
    <>
      <div ref={triggerRef} style={{ display: 'inline-block' }}>
        <button
          disabled={disabled}
          onClick={toggle}
          style={{
            ...triggerStyle,
            background: open ? `${primary}12` : '#fff',
            borderColor: open ? primary : '#d1d5db',
            color: open ? primary : '#374151',
          }}
          onMouseEnter={e => {
            if (disabled) return
            e.currentTarget.style.background = `${primary}12`
            e.currentTarget.style.borderColor = primary
            e.currentTarget.style.color = primary
          }}
          onMouseLeave={e => {
            e.currentTarget.style.background = open ? `${primary}12` : '#fff'
            e.currentTarget.style.borderColor = open ? primary : '#d1d5db'
            e.currentTarget.style.color = open ? primary : '#374151'
          }}
        >
          <PrinterIcon />
          Print
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"
            style={{ transition: 'transform .15s', transform: open ? 'rotate(180deg)' : 'rotate(0deg)' }}
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
      </div>

      {open && pos && createPortal(
        <div
          ref={dropdownRef}
          style={{
            position: 'fixed',
            top: pos.bottom + 6,
            left: pos.right - 180,
            zIndex: 99999,
            background: '#fff',
            border: '1px solid #e5e7eb',
            borderRadius: 8,
            boxShadow: '0 8px 24px rgba(0,0,0,.12)',
            minWidth: 180,
            padding: '4px 0',
          }}
        >
          {reports.map(r => (
            <button
              key={r.path}
              onClick={() => { onSelect(r.path); setOpen(false) }}
              style={{
                display: 'flex', alignItems: 'center', gap: 8,
                width: '100%', padding: '8px 14px',
                border: 'none', background: 'transparent',
                cursor: 'pointer', fontSize: 13,
                color: '#374151', fontFamily: 'Outfit, sans-serif',
                textAlign: 'left', transition: 'background .1s',
              }}
              onMouseEnter={e => {
                e.currentTarget.style.background = `${primary}12`
                e.currentTarget.style.color = primary
                const svg = e.currentTarget.querySelector('svg')
                if (svg) svg.style.stroke = primary
              }}
              onMouseLeave={e => {
                e.currentTarget.style.background = 'transparent'
                e.currentTarget.style.color = '#374151'
                const svg = e.currentTarget.querySelector('svg')
                if (svg) svg.style.stroke = '#9ca3af'
              }}
            >
              <FileIcon color="#9ca3af" />
              {r.label}
            </button>
          ))}
        </div>,
        document.body
      )}
    </>
  )
}

 
 

function TaskDropdown({
  actions,
  onSelect,
}: {
  actions: any[]
  onSelect: (key: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<any>(null)

  const triggerRef = useRef<HTMLDivElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)

  const primary = getPrimary()

  const toggle = () => {
    if (!open && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect()
      setPos(rect)
    }
    setOpen(o => !o)
  }

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        !triggerRef.current?.contains(target) &&
        !dropdownRef.current?.contains(target)
      ) {
        setOpen(false)
      }
    }
    document.addEventListener('click', handler)
    return () => document.removeEventListener('click', handler)
  }, [open])

  // ── Shared trigger button style ───────────────────────────────────────────
  const triggerStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 5,
    padding: '5px 13px', borderRadius: 5,
    border: '1px solid #d1d5db', background: '#fff',
    color: '#374151', fontSize: 12, fontWeight: 500,
    cursor: 'pointer', fontFamily: 'Outfit, sans-serif',
    whiteSpace: 'nowrap', transition: 'all .12s',
    userSelect: 'none',
  }

  // ── Clipboard-check icon (trigger) ────────────────────────────────────────
  const TriggerIcon = () => (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none"
      stroke={primary} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 11l3 3L22 4" />
      <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
    </svg>
  )

  // ── Tick icon (dropdown item) ─────────────────────────────────────────────
  const ItemIcon = ({ color }: { color: string }) => (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none"
      stroke={color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
      style={{ flexShrink: 0 }}>
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )

  // ── Single action — plain button, no dropdown ─────────────────────────────
  if (actions.length === 1) {
    return (
      <div style={{ display: 'inline-block' }}>
        <button
          onClick={() => onSelect(actions[0].key)}
          style={triggerStyle}
          onMouseEnter={e => {
            e.currentTarget.style.background = `${primary}12`
            e.currentTarget.style.borderColor = primary
          }}
          onMouseLeave={e => {
            e.currentTarget.style.background = '#fff'
            e.currentTarget.style.borderColor = '#d1d5db'
          }}
        >
          <TriggerIcon />
          {actions[0].caption || actions[0].name}
        </button>
      </div>
    )
  }

  // ── Multiple actions — dropdown ───────────────────────────────────────────
  return (
    <>
      {/* Trigger */}
      <div ref={triggerRef} style={{ display: 'inline-block' }}>
        <button
          onClick={toggle}
          style={{
            ...triggerStyle,
            background: open ? `${primary}12` : '#fff',
            borderColor: open ? primary : '#d1d5db',
            color: open ? primary : '#374151',
          }}
          onMouseEnter={e => {
            e.currentTarget.style.background = `${primary}12`
            e.currentTarget.style.borderColor = primary
            e.currentTarget.style.color = primary
          }}
          onMouseLeave={e => {
            e.currentTarget.style.background = open ? `${primary}12` : '#fff'
            e.currentTarget.style.borderColor = open ? primary : '#d1d5db'
            e.currentTarget.style.color = open ? primary : '#374151'
          }}
        >
          <TriggerIcon />
          Task
          {/* chevron */}
          <svg
            width="10" height="10" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"
            style={{ transition: 'transform .15s', transform: open ? 'rotate(180deg)' : 'rotate(0deg)' }}
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
      </div>

      {/* Portal dropdown */}
      {open && pos && createPortal(
        <div
          ref={dropdownRef}
          style={{
            position: 'fixed',
            top: pos.bottom + 6,
            left: pos.right - 180,
            zIndex: 99999,
            background: '#fff',
            border: '1px solid #e5e7eb',
            borderRadius: 8,
            boxShadow: '0 8px 24px rgba(0,0,0,.12)',
            minWidth: 180,
            padding: '4px 0',
          }}
        >
          {actions.map((a: any) => {
            // per-item hover color tracked via data attribute trick
            return (
              <button
                key={a.key}
                onClick={() => { onSelect(a.key); setOpen(false) }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8,
                  width: '100%', padding: '8px 14px',
                  border: 'none', background: 'transparent',
                  cursor: 'pointer', fontSize: 13,
                  color: '#374151', fontFamily: 'Outfit, sans-serif',
                  textAlign: 'left', transition: 'background .1s',
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.background = `${primary}12`
                  e.currentTarget.style.color = primary
                  // tint the icon too
                  const svg = e.currentTarget.querySelector('svg')
                  if (svg) svg.style.stroke = primary
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.background = 'transparent'
                  e.currentTarget.style.color = '#374151'
                  const svg = e.currentTarget.querySelector('svg')
                  if (svg) svg.style.stroke = '#9ca3af'
                }}
              >
                <ItemIcon color="#9ca3af" />
                {a.caption || a.name}
              </button>
            )
          })}
        </div>,
        document.body
      )}

      <style>{`
        @media (max-width: 900px) {
          .css-form-toolbar { padding: 0 6px !important; gap: 3px !important; flex-wrap: nowrap !important; overflow-x: auto !important; min-height: 40px !important; }
          .css-form-toolbar .css-btn-label { display: none !important; }
          .css-form-toolbar button { padding: 5px 7px !important; font-size: 11px !important; min-width: 0 !important; flex-shrink: 0 !important; }
          .css-toolbar-title { display: none !important; }
          .css-toolbar-spacer { display: none !important; }
        }
      `}</style>

    </>
  )
}