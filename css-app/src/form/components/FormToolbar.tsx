// ── FormToolbar.tsx ───────────────────────────────────────────────────────────
// Matches Oracle FormToolbar design.
// Left:  Form caption · record badge · status badges (Save Locked, etc.)
// Right: New · Search · Save · Save & New · Attachment · Delete · Print · ListView


import toast from 'react-hot-toast'
import { apiInstance } from '../../api'
import { useFormState } from '../service/FormContext'
import { FormStatus } from '../service/FormService'
import { appService } from '../../services/AppService'
import { useEffect, useRef, useState } from 'react'
import AuditPanel from '../../components/AuditPanel'
import DPDPAuditPanel from '../../components/DPDPAuditPanel'
import { dpdpService } from '../../services/DPDPService'
import { createPortal } from 'react-dom'

function getPrimary() {
  const cssVar = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
  if (cssVar) return cssVar
  return (getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()) || (window as any).__cssAppPrimary || appService.profile?.theme?.light?.primary || '#0d5eaa'
}

// ── Toolbar button ────────────────────────────────────────────────────────────
function Btn({ label, icon, onClick, disabled = false, danger = false, active = false }: {
  label: string; icon?: string; onClick: () => void
  disabled?: boolean; danger?: boolean; active?: boolean
}) {
  const primary = getPrimary()
  const isMobile = window.innerWidth <= 900
  const base: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 5,
    padding: isMobile ? '5px 7px' : '5px 13px', borderRadius: 5,
    border: '1px solid',
    borderColor: disabled ? '#e5e7eb' : danger ? '#fca5a5' : '#d1d5db',
    background: disabled ? '#f9fafb' : active ? `${primary}15` : '#fff',
    color: disabled ? '#d1d5db' : danger ? '#dc2626' : active ? primary : '#374151',
    fontSize: 12, fontWeight: 500, cursor: disabled ? 'not-allowed' : 'pointer',
    fontFamily: 'Outfit, sans-serif', whiteSpace: 'nowrap' as const,
    transition: 'all .12s', userSelect: 'none' as const,
    flexShrink: 0,
  }
  return (
    <button disabled={disabled} onClick={onClick} style={base} title={label}
      onMouseEnter={e => {
        if (!disabled) {
          (e.currentTarget as HTMLElement).style.background = danger ? '#fef2f2' : `${primary}12`
            ; (e.currentTarget as HTMLElement).style.borderColor = danger ? '#fca5a5' : primary
        }
      }}
      onMouseLeave={e => {
        if (!disabled) {
          (e.currentTarget as HTMLElement).style.background = active ? `${primary}15` : '#fff'
            ; (e.currentTarget as HTMLElement).style.borderColor = danger ? '#fca5a5' : '#d1d5db'
        }
      }}
    >
      {icon && <span style={{ fontSize: 13 }}>{icon}</span>}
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
  const [printReports, setPrintReports] = useState<{ path: string; label: string }[]>([])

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
  }, [svc.appName, svc.schema?.name])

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

  const postAudit = async (changes: any[], recid: number) => {
    if (!changes.length) { console.log('[audit] no changes detected'); return }
    console.log('[audit] posting', changes.length, 'changes for recid', recid)
    try {
      await apiInstance.post(`/api/audit/${svc.appName}/log`, {
        formname: svc.schema?.name?.trim(),
        username: (appService.variables as any)?.username ?? '',
        recid: String(recid),
        changes,
      })
      console.log('[audit] saved OK')
    } catch (e) { console.error('[audit] failed', e) }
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
        await postAudit(changes, savedRecid)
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

  const handlePrint = async (name: string) => {
    try {
      const url = await svc.print(name, false)
      setPrintUrl(url); setPrintOpen(true)
    } catch (e: any) {
      toast.error(e.message)
    }
  }

  // Base URL for this record's attachments
  const attachBase = () => {
    const name = svc.schema?.name?.trim() ?? ''
    return `/api/app-users/${svc.appName}/forms/${name}/${svc.recid}/attachments`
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

    ;(async () => {
      try {
        const url = await svc.print(req.printName, req.silent)
        if (req.silent) {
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
          setPrintUrl(url)
          setPrintOpen(true)
        }
      } catch (e: any) {
        toast.error(e?.message ?? 'Print failed')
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
    if (svc.modified) return { label: 'Unsaved', bg: '#fff7ed', color: '#ea580c' }
    if (svc.readonly) return { label: 'Read Only', bg: '#fef3c7', color: '#b45309' }
    return null
  })()

  const statusBadges = Object.values(svc.status).filter(s => !s.name.startsWith('__'))
  

  const isMobile = window.innerWidth <= 900

  return (
    <>
      {/* ── Toolbar row ── */}
      <div className="css-form-toolbar" style={{
        display: 'flex', alignItems: 'center',
        flexWrap: isMobile ? 'nowrap' : 'wrap',
        padding: isMobile ? '0 6px' : '0 16px',
        background: '#fff', borderBottom: '1px solid #e5e7eb',
        flexShrink: 0, gap: isMobile ? 3 : 6,
        minHeight: isMobile ? 40 : 46, overflowX: 'auto',
      }}>

        {/* Title — hidden on mobile */}
        {!isMobile && (
          <span className="css-toolbar-title" style={{ fontSize: 15, fontWeight: 700, color: '#111', whiteSpace: 'nowrap' }}>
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
        {svc.enableNew && <Btn icon="📄" label="New" onClick={handleNew} disabled={!!lockedByOther || !svc.permCanNew} />}
        {/* View=false hides Search */}
        {svc.enableSearch && svc.permCanView && <Btn icon="🔍" label="Search" onClick={() => onSearch?.()} />}

        {svc.enableSave && (
          <>
            {/* Edit=false disables Save on loaded records; New=false disables Save on new records */}
            <Btn icon="💾" label="Save" onClick={handleSave}
              disabled={!svc.canSave || svc.isSaving || !!lockedByOther
                || (!svc.isNew && !svc.permCanEdit)
                || (svc.isNew && !svc.permCanNew)}
              active={!lockedByOther && !!(svc.modified && svc.canSave)}
              data-form-save-btn />
            {svc.isNew && svc.permCanNew && (
              <Btn icon="💾" label="Save & New" onClick={handleSaveAndNew}
                disabled={!svc.canSave || svc.isSaving || !!lockedByOther || !svc.permCanNew}
                active={!lockedByOther && !!(svc.modified && svc.canSave)}
              />
            )}
          </>
        )}

        {schema.buttons.showAttachment && svc.enableAttachment && (
          <Btn
            icon="📎"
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
          <Btn icon="📋" label="Audit" onClick={() => setAuditOpen(true)} />
        )}
        {schema.dpdpAudit && !svc.isNew && svc.recid > 0 && (
          <Btn icon="🛡️" label="DPDP" onClick={() => setDpdpOpen(true)} />
        )}

        {svc.enableDelete && svc.permCanDelete && (
          <Btn icon="🗑️" label="Delete" onClick={handleDelete}
            disabled={!svc.canDelete || svc.isDeleting || !!lockedByOther} danger />
        )}

        {svc.enablePrint && printReports.length > 0 && (
          <PrintDropdown reports={printReports} onSelect={handlePrint}
            disabled={svc.recid <= 0} />
        )}

        {svc.enableListView && svc.permCanView && (
          <Btn icon="📋" label="ListView"
            onClick={() => {
              onListView?.()
              svc.setFormMode(svc.formMode === 'page' ? 'list' : 'page')
            }}
          />
        )}
        </>}
      </div>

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