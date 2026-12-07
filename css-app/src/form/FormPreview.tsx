// ── FormPreview.tsx ───────────────────────────────────────────────────────────
// Top-level form renderer. Mirrors old FormPreview → FormToolbar + FormSimulator.
// No Formily. No @bss/* packages.

import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { IFormMeta } from './service/FormService'
import { FormServiceProvider, useFormState } from './service/FormContext'
import toast from 'react-hot-toast'
import { useAppService } from '../services/AppServiceContext'
import FormToolbar from './components/FormToolbar'
import DataContainerLayout from './layout/DataContainerLayout'
import SearchDialog from './layout/SearchDialog'
import { appService } from '../services/AppService'
import DebugPanel from './components/DebugPanel'
import ListViewMode from './layout/ListViewMode'
import { acquireRecordLock, releaseRecordLock, releaseRecordLockBeacon } from '../api'
import { dpdpService } from '../services/DPDPService'
import { applyVoicePrefill } from './service/voicePrefill'

// ── Public API: <FormPreview page={...} /> ─────────────────────────────────
interface FormPreviewProps {
  page: IFormMeta
  openRecId?: number | string
  initialValues?: Record<string, any>   // pre-fill fields on new form (lcate='open')
  hideToolbarSave?: boolean             // hide Save button from form toolbar (popup mode)
  onSaveClose?: () => void              // called after successful save (for popup Save & Close)
  onValues?: (values: Record<string, any>) => void   // emit scalar field values on change (composite-page master)
  onModifiedChange?: (modified: boolean) => void     // emit modified state for popup save button enable/disable
  /** do not focus the first field (and so not drop its list open) — a screen beside a report on a composite page */
  noAutoFocus?: boolean
}

export default function FormPreview({ page, openRecId, initialValues, hideToolbarSave, onSaveClose, onValues, onModifiedChange, noAutoFocus }: FormPreviewProps) {
  const appSvc = useAppService()

  // Normalise the page object to IFormMeta — handles both v1.7 and older shapes
  const schema: IFormMeta = useMemo(() => {
    const s = normalise(page)
    if (hideToolbarSave && s.buttons) s.buttons.showSave = false
    return s
  }, [page, hideToolbarSave])

  // Resolve CRUD permissions for this screen
  const screenPerms = useMemo(() => appSvc.getScreenPerms(schema.name), [appSvc, schema.name])

  return (
    <FormServiceProvider
      key={schema.name}
      schema={schema}
      appName={appSvc.appName}
      appVars={{ ...(appSvc.variables ?? {}), ...(appSvc.appFunctions ?? {}) }}
      screenPerms={screenPerms}
    >
      <FormShell openRecId={openRecId} initialValues={initialValues} onSaveClose={onSaveClose} onValues={onValues} onModifiedChange={onModifiedChange} noAutoFocus={noAutoFocus} />
    </FormServiceProvider>
  )
}

// ── FormShell — inner component that can use useFormState ──────────────────
function FormShell({ openRecId, initialValues, onSaveClose, onValues, onModifiedChange, noAutoFocus }: { openRecId?: number | string; initialValues?: Record<string,any>; onSaveClose?: () => void; onValues?: (values: Record<string, any>) => void; onModifiedChange?: (modified: boolean) => void; noAutoFocus?: boolean }) {
  const svc = useFormState()
  // read by HeaderDocumentView / GridDocumentView before they auto-focus the first field
  ;(svc as any).noAutoFocus = !!noAutoFocus
  const [searchOpen, setSearchOpen] = useState(false)
  const [debugOpen, setDebugOpen] = useState(false)
  const [navList,    setNavList]    = useState<number[]>([])
  const [navIdx,     setNavIdx]     = useState(-1)
  const [winWidth,   setWinWidth]   = useState(window.innerWidth)

  // ── Record lock state ─────────────────────────────────────────────────────
  // lockedByOther: set when the record we opened is already held by another user.
  // In that state the form is forced into readonly mode and a banner is shown.
  const [lockedByOther, setLockedByOther] = useState<string | null>(null)
  // Use a ref for lock tracking to avoid stale-closure issues in callbacks.
  // { formName, recId } when we hold a lock, null otherwise.
  const currentLockRef = useRef<{ formName: string; recId: number } | null>(null)

  const releaseLock = useCallback(async () => {
    const lk = currentLockRef.current
    if (!lk) return
    currentLockRef.current = null
    try {
      await releaseRecordLock(svc.appName, lk.formName, lk.recId)
    } catch { /* silent — server TTL will expire it */ }
  }, [svc.appName])

  // One lock attempt per record at a time — whoever starts it (open, prev/next, search, or the
  // read-only watcher below); prevents a second POST /lock while the first is still in flight
  const lockBusy = useRef(false)
  const lockTriedFor = useRef<number | null>(null)
  const tryAcquireLock = useCallback(async (formName: string, recId: number) => {
    if (lockBusy.current && lockTriedFor.current === recId) return
    lockBusy.current = true
    lockTriedFor.current = recId
    try { await _tryAcquireLock(formName, recId) } finally { lockBusy.current = false }
  }, [svc])  // eslint-disable-line react-hooks/exhaustive-deps

  const _tryAcquireLock = async (formName: string, recId: number) => {
    // Release any previously held lock first (direct ref — no stale state)
    const prev = currentLockRef.current
    if (prev) {
      try { await releaseRecordLock(svc.appName, prev.formName, prev.recId) } catch { }
      currentLockRef.current = null
    }
    setLockedByOther(null)

    // A record that is read-only for this user (ReadOnly Expression, cancelled record, no edit
    // permission…) cannot be edited, so it takes no edit lock — other users can still edit it
    if (svc.readonly) { lockTriedFor.current = null; return }   // may become editable later → try again then

    try {
      const res = await acquireRecordLock(svc.appName, formName, recId)
      const data = res.data as any
      if (data.locked) {
        currentLockRef.current = { formName, recId }
        setLockedByOther(null)
      } else {
        // Held by someone else → show banner; overlay blocks all interaction
        setLockedByOther(data.lockedBy as string)
      }
    } catch {
      // Lock service unavailable — open normally (graceful degradation)
      setLockedByOther(null)
    }
  }

  useEffect(() => {
    const h = () => setWinWidth(window.innerWidth)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])

  const [formLoading, setFormLoading] = useState(!!openRecId)
  const initiated = useRef(false)
  useEffect(() => {
    if (initiated.current) return
    initiated.current = true
    if (openRecId) {
      svc.openForm(Number(openRecId)).then(() => {
        tryAcquireLock(svc.schema.name, Number(openRecId))
        setFormLoading(false)
        // DPDP: log VIEW of PII fields
        dpdpService.logView(svc.schema, Number(openRecId))
      }).catch(() => setFormLoading(false))
    } else {
      // Pass initialValues directly into newForm() so they are applied inside
      // _initNew() AFTER the async _prefetchSvrValues() network call completes.
      // The old approach (setTimeout 100ms + setFieldValue) lost a race with
      // _prefetchSvrValues → _initNew() running after the timeout and overwriting
      // the setFieldValue calls back to default values — causing NaN / blank fields
      // on the second popup open (params applied, then wiped by late _initNew).
      const extra: Record<string, any> = {}
      // __prefill = chatbot "new advance payment kaveri 25000 for diesel": party / amount / narration, matched to
      // this screen's fields after the new entry is ready (the chatbot does not know the field names)
      const { __prefill, ...initVals } = initialValues || {}
      if (initialValues) {
        Object.entries(initVals).forEach(([field, value]) => {
          if (value !== undefined && value !== null && value !== '')
            extra[field] = value
        })
      }
      const ready = svc.newForm(extra)
      // Opened from a link to create a record (report "Add Group" → Ledger Group with its parent):
      // start on the form, not the screen's default List View
      if (initialValues && Object.keys(initialValues).length) svc.setFormMode('page')
      if (__prefill && typeof __prefill === 'object') {
        Promise.resolve(ready).then(() => applyVoicePrefill(svc, __prefill)).then(({ filled, missed }) => {
          if (filled.length) toast.success(`Filled — ${filled.join(' · ')}`, { duration: 5000 })
          if (missed.length) toast(`Not found on this screen: ${missed.join(', ')} — please enter it.`, { icon: 'ℹ️', duration: 6000 })
        }).catch(() => { /* the entry stays as a plain new entry */ })
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Emit svc.modified changes so popup can enable/disable Save buttons
  useEffect(() => {
    if (!onModifiedChange) return
    // Subscribe to FormService changes and emit modified state
    const unsub = svc.subscribe(() => {
      onModifiedChange(svc.modified)
    })
    return unsub
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svc, onModifiedChange])

  // Read-only can change while the record is open (e.g. an On Load action): hold the edit lock
  // only while the record is editable
  useEffect(() => {
    return svc.subscribe(() => {
      if (lockBusy.current || svc.isNew || !(svc.recid > 0)) return
      const held = currentLockRef.current
      if (svc.readonly) {
        lockTriedFor.current = null
        if (held) void releaseLock()
      } else if (!held && !lockedByOther && lockTriedFor.current !== Number(svc.recid)) {
        void tryAcquireLock(svc.schema.name, Number(svc.recid))
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svc, lockedByOther])

  // Release lock when the component unmounts (tab closed / navigated away)
  useEffect(() => {
    return () => { releaseLock() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Closing the tab / browser does not run React cleanup reliably, and the lock would then sit
  // in the server's store for the whole TTL (30 min) — blocking the user's own next session.
  // pagehide fires in that case, and fetch(keepalive) still reaches the server.
  useEffect(() => {
    const bye = () => {
      const lk = currentLockRef.current
      if (!lk) return
      currentLockRef.current = null
      releaseRecordLockBeacon(svc.appName, lk.formName, lk.recId)
    }
    window.addEventListener('pagehide', bye)
    return () => window.removeEventListener('pagehide', bye)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svc.appName])

  // Hidden save trigger — called by popup bottom bar "Save & Close" button
  const handlePopupSave = async () => {
    try {
      await svc.saveForm()
      if (onSaveClose) onSaveClose()
    } catch (err: any) {
      // Show validation errors and API errors to the user.
      // Previously errors were silently swallowed — user had no feedback.
      const msg = err?.message ?? String(err ?? 'Save failed')
      if (msg && msg !== 'Save cancelled by action') {
        toast.error(msg, { duration: 5000, position: 'top-center' })
      }
    }
  }

  // Hidden save-only trigger — called by popup bottom bar "Save" button.
  // Saves without closing the popup so the user can continue editing.
  const handlePopupSaveOnly = async () => {
    try {
      await svc.saveForm()
      // Don't close — stay on form for further edits
    } catch (err: any) {
      const msg = err?.message ?? String(err ?? 'Save failed')
      if (msg && msg !== 'Save cancelled by action') {
        toast.error(msg, { duration: 5000, position: 'top-center' })
      }
    }
  }

  // Navigate to a sibling record by offset (-1 = prev, +1 = next)
  const navigateBy = async (offset: -1 | 1) => {
    const newIdx = navIdx + offset
    if (newIdx < 0 || newIdx >= navList.length) return
    await releaseLock()
    await svc.openForm(navList[newIdx])
    setNavIdx(newIdx)
    tryAcquireLock(svc.schema.name, navList[newIdx])
    dpdpService.logView(svc.schema, navList[newIdx])
  }

  // Called by ListViewMode when a row is clicked — receives the id + full ordered list
  const handleListSelect = async (id: number, orderedIds: number[]) => {
    setNavList(orderedIds)
    setNavIdx(orderedIds.indexOf(id))
    await releaseLock()
    await svc.openForm(id)
    svc.setFormMode('page')
    tryAcquireLock(svc.schema.name, id)
    dpdpService.logView(svc.schema, id)
  }

  // When the user creates a new form, release any existing record lock
  const handleNewForm = useCallback(async () => {
    await releaseLock()
    setLockedByOther(null)
  }, [releaseLock])

  const canPrev = navIdx > 0
  const canNext = navIdx >= 0 && navIdx < navList.length - 1

  // Emit scalar field values upward whenever they change (Screen → Report master).
  const valuesSnapshot: Record<string, any> = {}
  if (onValues) {
    for (const k in (svc.values || {})) {
      const v = (svc.values as any)[k]
      if (Array.isArray(v)) continue
      valuesSnapshot[k] = v
    }
  }
  const valuesKey = onValues ? JSON.stringify(valuesSnapshot) : ''
  useEffect(() => { if (onValues) onValues(valuesSnapshot) /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [valuesKey])

  // ── Lock banner colours ──────────────────────────────────────────────────
  const lockBannerBg    = '#fff8e6'
  const lockBannerBorder= '#f59e0b'
  const lockBannerText  = '#92400e'

  if (formLoading) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', flexDirection: 'column', gap: 12, color: '#6b7280' }}>
      <div style={{ width: 32, height: 32, border: '3px solid #e5e7eb', borderTopColor: '#3b82f6', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
      <span style={{ fontSize: 13 }}>Loading...</span>
      <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  )

  return (
    <div className="css-form-field" style={{ height: '100%', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden',
      fontFamily: 'var(--css-form-font)',
      fontSize: 'var(--css-form-fontsize)',
    }}>
      {/* Hidden button — triggered by popup bottom bar to invoke svc.saveForm() */}
      {/* Also used by Home.tsx to detect modified state for close-tab guard */}
      <button data-form-save-btn data-form-modified={svc.modified ? '1' : '0'} data-form-values={svc.modified ? JSON.stringify(svc.values) : ''} style={{ display: 'none' }} onClick={onSaveClose ? handlePopupSaveOnly : undefined} />
      {onSaveClose && (
        <button data-popup-form-save data-form-modified={svc.modified ? '1' : '0'} style={{ display: 'none' }} onClick={handlePopupSave} />
      )}
      <FormToolbar
          onSearch={() => setSearchOpen(true)}
          onListView={() => {
            releaseLock()
            setLockedByOther(null)
            setNavList([])
            setNavIdx(-1)
          }}
          onNew={handleNewForm}
          lockedByOther={lockedByOther ?? undefined}
          canPrev={svc.formMode === 'page' ? canPrev : undefined}
          canNext={svc.formMode === 'page' ? canNext : undefined}
          navIdx={svc.formMode === 'page' ? navIdx : undefined}
          navTotal={svc.formMode === 'page' ? navList.length : undefined}
          onPrev={() => navigateBy(-1)}
          onNext={() => navigateBy(1)}
        />

      {/* ── Form-level loading overlay — triggered by form.setLoading(true) ── */}
      {(svc as any).formLoading && (() => {
        const loadingCaption = typeof (svc as any).formLoading === 'string'
          ? (svc as any).formLoading
          : 'Processing...'
        return (
          <div style={{
            position: 'absolute', inset: 0, zIndex: 1200,
            background: 'rgba(255,255,255,0.75)',
            backdropFilter: 'blur(2px)',
            display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center',
            gap: 14,
          }}>
            <div style={{
              width: 44, height: 44,
              border: '4px solid #e2e8f0',
              borderTopColor: '#2563eb',
              borderRadius: '50%',
              animation: 'spin 0.75s linear infinite',
            }} />
            <span style={{
              fontFamily: "'Outfit', sans-serif",
              fontSize: 14, fontWeight: 500, color: '#374151',
            }}>
              {loadingCaption}
            </span>
            <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
          </div>
        )
      })()}

      {/* ── Locked-by-another-user banner ── */}
      {lockedByOther && svc.formMode === 'page' && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10,
          padding: '7px 16px',
          background: lockBannerBg,
          borderBottom: `2px solid ${lockBannerBorder}`,
          fontFamily: "'Outfit', sans-serif",
          fontSize: 13,
          color: lockBannerText,
          flexShrink: 0,
        }}>
          <span style={{ fontSize: 18, flexShrink: 0 }}>🔒</span>
          <span>
            This record is currently open by{' '}
            <strong style={{ color: '#7c2d12' }}>{lockedByOther}</strong>.
            {' '}You are viewing in <strong>read-only mode</strong>.
          </span>
        </div>
      )}

      {/* Content area */}
      {svc.formMode === 'list' ? (
        <div style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <ListViewMode onSelect={handleListSelect} />
        </div>
      ) : (
        <div style={{ position: 'relative', flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', display: 'flex', flexDirection: 'column', WebkitOverflowScrolling: 'touch' } as React.CSSProperties}>
          {/* ── Lock overlay — blocks all clicks/edits when another user holds the lock ── */}
          {lockedByOther && (
            <div style={{
              position: 'absolute', inset: 0, zIndex: 999,
              background: 'rgba(255,255,255,0.35)',
              cursor: 'not-allowed',
              pointerEvents: 'all',
            }} />
          )}
          {/* ── Watermark — Form Properties → Watermark Expression / Watermark Style ──
              Above the fields but ignores the mouse, so the form stays usable. */}
          {(() => {
            const wmk = svc.watermark()
            if (!wmk) return null
            // Drawn as SVG so the stamp always scales to fit — a long caption shrinks
            // instead of running past the edges of the form.
            const text = wmk.text.toUpperCase()
            const F = 100                                   // nominal font size inside the viewBox
            const W = Math.max(1, text.length) * 0.68 * F   // text width incl. letter spacing
            const H = F * 1.34                              // box height around the text
            const rad = Math.abs(wmk.angle) * Math.PI / 180
            const BW = W * Math.cos(rad) + H * Math.sin(rad)
            const BH = W * Math.sin(rad) + H * Math.cos(rad)
            const scale = Math.min(100, Math.max(20, wmk.size)) / 100   // 100 = fills the form, lower = smaller
            return (
              // sticky + zero height: the stamp stays in view while the form scrolls
              <div aria-hidden style={{
                position: 'sticky', top: 0, left: 0, height: 0, zIndex: 50,
                pointerEvents: 'none', userSelect: 'none',
              }}>
                <div style={{
                  position: 'absolute', top: 0, left: 0, width: '100%', height: '68vh',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
                }}>
                  <svg viewBox={`0 0 ${BW} ${BH}`} preserveAspectRatio="xMidYMid meet"
                    style={{ width: `${92 * scale}%`, height: `${76 * scale}%`, overflow: 'visible',
                             opacity: wmk.opacity, color: wmk.color }}>
                    <g transform={`rotate(${wmk.angle} ${BW / 2} ${BH / 2})`}>
                      {wmk.border && (
                        <rect x={(BW - W) / 2} y={(BH - H) / 2} width={W} height={H} rx={18}
                          fill="none" stroke="currentColor" strokeWidth={10} />
                      )}
                      <text x={BW / 2} y={BH / 2} textAnchor="middle" dominantBaseline="central"
                        fontSize={F} fontWeight={900} letterSpacing={F * 0.06} fill="currentColor"
                        fontFamily="inherit">{text}</text>
                    </g>
                  </svg>
                </div>
              </div>
            )
          })()}
          <div style={(() => {
            const raw = (svc.schema as any)._rawStyles ?? svc.schema.styles
            const s = parseStyles(raw, winWidth) ?? {}
            const isGrid = 'gridTemplateAreas' in (s as any) || 'gridTemplateColumns' in (s as any) || 'gridTemplate' in (s as any)
            const base: React.CSSProperties = {
              overflow: 'auto',  // allow grid forms to scroll vertically so all DCs are reachable
              display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1,
            }
            if (!s || !Object.keys(s).length) return base
            const { dcProps: _dcProps, ...cssOnly } = s as any
            return { ...base, ...(isGrid ? { display: 'grid' } : {}), ...cssOnly }
          })()}>
            <DataContainerLayout />
          </div>
        </div>
      )}

      {searchOpen && <SearchDialog onClose={() => setSearchOpen(false)} />}
      {debugOpen && <DebugPanel onClose={() => setDebugOpen(false)} />}

      {/* Debug button — only when form.debug=true AND user.debug='T' */}
      {!!svc?.schema?.debug && appService.variables?.['debug'] === 'T' && (
        <button
          onClick={() => setDebugOpen(p => !p)}
          title="Debug Panel — runtime diagnostics"
          style={{
            position: 'fixed', bottom: 72, right: 18, zIndex: 1200,
            width: 40, height: 40, borderRadius: '50%',
            background: debugOpen ? '#1e40af' : '#1e293b',
            border: '2px solid #334155',
            color: '#60a5fa', fontSize: 16, cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            boxShadow: '0 2px 8px rgba(0,0,0,.4)',
          }}>
          🔍
        </button>
      )}
    </div>
  )
}

// ── Normalise — handle version differences ────────────────────────────────
// Parse a styles value — accepts JSON string or plain object
// Strips nested selector keys (e.g. "> div") that are invalid as inline styles
// Extracts "body" sub-key if present (group.styles pattern)
// Handles desktop/mobile responsive keys: picks the right branch by winWidth
function parseStyles(s: any, winWidth?: number): React.CSSProperties | undefined {
  if (!s) return undefined
  try {
    const parsed = typeof s === 'string' ? JSON.parse(s) : s
    if (!parsed || typeof parsed !== 'object') return undefined

    // ── Responsive: { desktop: {...}, mobile: {...} } ──
    if ('desktop' in parsed || 'mobile' in parsed || 'tablet' in parsed) {
      const w = winWidth ?? window.innerWidth
      const branch = w <= 900
        ? (parsed.mobile ?? parsed.desktop ?? parsed)
        : w <= 1200
          ? (parsed.tablet ?? parsed.desktop ?? parsed)
          : (parsed.desktop ?? parsed)
      return parseStyles(branch, winWidth)
    }

    const source = (parsed.body && typeof parsed.body === 'object') ? parsed.body : parsed
    const flat: Record<string, any> = {}
    for (const [k, v] of Object.entries(source)) {
      // Keep flat CSS values AND dcProps (nested object used by DataContainerLayout)
      if (k === 'dcProps') { flat[k] = v; continue }
      if (typeof v !== 'object' || Array.isArray(v)) flat[k] = v
    }
    return Object.keys(flat).length ? flat : undefined
  } catch { return undefined }
}

export function normalise(page: any): IFormMeta {
  return {
    name:         page.name     ?? '',
    caption:      page.caption  ?? '',
    captionIcon:  page.captionIcon,
    version:      page.version  ?? '3.1',
    layout:       page.layout   ?? 'default',
    mobileLayout: page.mobileLayout,
    tabletLayout: page.tabletLayout,
    viewMode:     page.viewMode ?? 'page',
    advancedMode: !!page.advancedMode,
    saveCtrl:     page.saveCtrl ?? page.saveControl,
    delCtrl:      page.delCtrl  ?? page.deleteControl,
    cancelCtrl:   page.cancelCtrl,   // Form Properties → Cancel Expression (empty / true → Cancel allowed)
    readonlyCtrl: page.readonlyCtrl,
    formViewHideCtrl: page.formViewHideCtrl,   // Form Properties → Form View Hidden Expression (List view)
    watermarkCtrl:    page.watermarkCtrl,      // Form Properties → Watermark Expression
    watermarkStyle:   page.watermarkStyle,     // Form Properties → Watermark Style (JSON)
    filterData:   page.filterData,
    partition:    page.partition,   // Form Properties → Table Partition (+ ListView / Search filter variable)
    partitionActive: page.partitionActive,   // set by the server only when the tables really are partitioned
    allowCancel:  !!page.allowCancel,   // Form Properties → Cancel (opened records get a Cancel button)
    documents:    (page.documents ?? []).map(normaliseDoc),
    action:       page.action   ?? [],
    sdPost:       page.sdPost   ?? [],
    sdMap:        page.sdMap    ?? [],
    dcFillData:   page.dcFillData ?? page.fillData ?? [],
    fillData:     (() => {
      // Merge explicit fillData rules with rules derived from Fill-mode fields.
      // A Fill field stores: fillSource (the Select field name) and fillTarget (the SQL column).
      // We build an IFillData entry per source field, grouping all Fill fields that share the same source.
      const explicit: any[] = page.fillData ?? []
      const derived = new Map<string, any>()
      for (const doc of page.documents ?? []) {
        const dcName = doc.name ?? 'dc1'
        for (const f of doc.fields ?? []) {
          if (f.modeOfEntry !== 'Fill' || !f.fillSource || !f.fillTarget || !f.name) continue
          const key = `${dcName}::${f.fillSource}`
          if (!derived.has(key)) {
            derived.set(key, {
              sourceDcName: dcName,
              sourceField: f.fillSource,
              targetDcName: dcName,
              fields: [],
            })
          }
          derived.get(key).fields.push({ sourceColumn: f.fillTarget, targetField: f.name })
        }
      }
      return [...explicit, ...Array.from(derived.values())]
    })(),
    variables:    page.variables ?? [],
    prints:       page.prints   ?? [],
    // Visual print designs (css-dev → Print tab). Must be copied explicitly —
    // this schema is built field-by-field, so unknown keys are dropped.
    printDesigns: Array.isArray(page.printDesigns) ? page.printDesigns : [],
    events:       page.events   ?? {},
    auditLog:     !!page.auditLog,
    dpdpAudit:    !!page.dpdpAudit,
    debug:        !!page.debug,
    buttons: {
      showNew:        page.buttons?.showNew        ?? true,
      showSave:       page.buttons?.showSave       ?? true,
      showDelete:     page.buttons?.showDelete     ?? true,
      showSearch:     page.buttons?.showSearch     ?? true,
      showListView:   page.buttons?.showListView   ?? false,
      showPrint:      page.buttons?.showPrint      ?? false,
      showAttachment: page.buttons?.showAttachment ?? false,
      showTask:       page.buttons?.showTask       ?? false,
      showAudit:      !!page.buttons?.showAudit,
      showAiFill:     !!page.buttons?.showAiFill,   // 📄 Fill from invoice (form/service/invoiceFill.ts)
    },
    aiFillHint: page.aiFillHint,
    functions: page.functions,
    styles: parseStyles(page.styles),
    _rawStyles: page.styles,  // keep raw for responsive re-parse on resize
    apiCalls: page.apiCalls,
  }
}

function normaliseDoc(doc: any) {
  return {
    name:        doc.name,
    caption:     doc.caption     ?? doc.name,
    captionIcon: doc.captionIcon,
    tableName:   doc.tableName   ?? doc.name,
    asGrid:      !!doc.asGrid,
    asPopGrid:   !!doc.asPopGrid,
    asAutoOpen:  !!doc.asAutoOpen,
    fields:      (doc.fields ?? []).map(normaliseField),
    groups:      (doc.groups ?? []).map((g: any) => ({
      ...g,
      cols:        g.cols ?? 24,
      // Do NOT inherit the desktop `cols` into mobile/tablet. Doing so forces the
      // same column count at every breakpoint and overflows narrow screens.
      // Left unset, HeaderDocumentView applies its responsive fallback
      // (mobile -> 1 column, tablet -> ceil(cols / 2)).
      mcols:       g.mcols,
      tcols:       g.tcols,
      // collapsible: default true for existing forms that pre-date this field.
      // Explicitly false only when the designer has set it to false.
      collapsible: g.collapsible !== false,
    })),
    noofCol:     doc.noofCol     ?? 2,
    readonly:    !!doc.readonly,
    hidden:      !!doc.hidden,
    height:      doc.height      ?? 240,
    showTitle:   doc.showTitle   ?? true,
    showTotal:   doc.showTotal   ?? false,
    allowNewRow: doc.allowNewRow ?? true,
    allowDelRow: doc.allowDelRow ?? true,
    allowEmpty:  doc.allowEmpty  ?? true,
    allowChanges:doc.allowChanges ?? true,
    allowExport: !!doc.allowExport,           // grid: ⤓ Export to Excel
    allowImport: !!doc.allowImport,           // grid: ⤒ Import from Excel / CSV
    importMode:  doc.importMode === 'replace' ? 'replace' : 'append',
    // grid: a Total row after each group of rows with the same key (display only)
    groupKeyField:    doc.groupKeyField    || undefined,
    groupTotalFields: doc.groupTotalFields || undefined,
    groupLabelField:  doc.groupLabelField  || undefined,
    groupTotalLabel:  doc.groupTotalLabel  || undefined,
    rowControl:  doc.rowControl,
    deleteControl: doc.deleteControl,
    popOpenControl:doc.popOpenControl,
    popOkControl:doc.popOkControl,
    popFooter:doc.popFooter,
    events:      doc.events      ?? {},
    styles:      parseStyles(doc.styles),
    uniqueFields: doc.uniqueFields,          // field names whose combination must be unique per row
    popSRCDC:    doc.popSRCDC,
    tableWidth:  doc.tableWidth,
    // grid Row Entry: 'popup' / 'both' → Add / Edit a row in a form popup (absent = inline grid)
    rowEntry:      doc.rowEntry === 'popup' || doc.rowEntry === 'both' ? doc.rowEntry : undefined,
    rowEntryCols:  doc.rowEntryCols,
    rowEntryWidth: doc.rowEntryWidth,
    mobileCols:    doc.mobileCols,     // mobile view: Row Entry popup columns (default 1)
  }
}

function normaliseField(f: any) {
  return {
    focusHint:    typeof f.focusHint === 'string' ? f.focusHint : '',   // shown while the field has focus
    key:          f.key          ?? f.name,
    name:         f.name,
    caption:      f.caption      ?? f.name,
    captionIcon:  (f as any).captionIcon,
    fieldType:    f.fieldType    ?? 'character',
    modeOfEntry:  f.modeOfEntry  ?? 'Input',
    hidden:       !!f.hidden,
    readonly:     !!f.readonly || (f.exprMode === 'expr' && f.isCalculated !== false),
    saveControl:  f.saveControl  ?? true,
    allowEmpty:   f.allowEmpty   ?? true,
    allowDuplicate: f.allowDuplicate ?? true,
    validation:   f.validation,
    defaultValue: f.defaultValue,
    multiLine:    !!f.multiLine,
    textCase:     f.textCase,
    isPassword:   !!f.isPassword,
    tableName:    f.tableName    ?? '',
    dcname:       f.dcname       ?? '',
    tScreen:      f.tScreen      ?? '',
    sql:          f.sql,
    listConfig:   f.listConfig,
    selectMode:   f.selectMode,
    isReference:  f.isReference,
    relations:    f.relations    ?? [],
    relatedFields: f.relatedFields ?? [],
    dateMode:     f.dateMode     ?? 'date',
    dateFormat:   f.dateFormat,
    timeFormat:   f.timeFormat,
    colWith:      f.colWith,
    mColWith:     f.mColWith,
    tColWith:     f.tColWith,
    colspan:      f.colspan,
    row:          f.row,
    group:        f.group,
    color:        f.color,
    exprMode:     f.exprMode,
    amountCurrency: f.amountCurrency,
    isCalculated:  f.isCalculated !== false,  // default true
    recalcOnLoad:  !!f.recalcOnLoad,           // true: always recalc on record open, ignore DB value
    expression:   f.expression,
    listValue:    f.listValue,
    liveSearch:   f.liveSearch,
    autoSelect:   f.autoSelect,
    allowSearch:  f.allowSearch,
    allowClear:   f.allowClear,
    isActionOnly: f.isActionOnly,
    prefix:       f.prefix,
    agNumLength:  f.agNumLength,
    fieldWidth:   f.fieldWidth,
    fieldDecimal: f.fieldDecimal,
    seqColumn:    f.seqColumn,
    agSourceType: f.agSourceType,
    agSourceExpr: f.agSourceExpr,
    agSeqExpr:    f.agSeqExpr,
    agSeparator:  f.agSeparator,
    agSourceSQL:  f.agSourceSQL,
    agSeqSQL:     f.agSeqSQL,
    sourceColumn: f.sourceColumn,
    grandTotal:   f.grandTotal,
    displayTotal: f.displayTotal,
    imgUpload:    f.imgUpload,
    camera:       f.camera,
    cameraFacing: (f as any).cameraFacing ?? 'back',
    imageMode:    f.imageMode,
    // Grid image field → one column of thumbnails in the record list.
    // normalise() rebuilds every field key by key, so this must be copied
    // explicitly or ListViewMode never sees it.
    showInListView: (f as any).showInListView,
    radioGroupList: f.radioGroupList ?? [],
    noLabel:      f.noLabel,
    isQRReader:   f.isQRReader,
    qrAlwaysOn:   f.qrAlwaysOn,
    prettyStyle:  f.prettyStyle,
    freeze:       f.freeze,
    isImage:      f.isImage,
    allowPos:     f.allowPos,
    fillSource:   f.fillSource,
    fillTarget:   f.fillTarget,
    isPII:        !!f.isPII,
    allowSubButton:      f.allowSubButton,
    popDCName:           f.popDCName,
    applyComma:          f.applyComma,
    popevents :          f.popevents,
    layoutOrientation:   f.layoutOrientation,
    styles: (() => {
      if (!f.styles) return undefined
      // Support { label, control, wrapper } object — each value may be a CSS object
      if (typeof f.styles === 'object' && !Array.isArray(f.styles)) {
        const s = f.styles as any
        // If it has label/control/wrapper keys → structured style
        if (s.label || s.control || s.wrapper) {
          return {
            label:   parseStyles(s.label),
            control: parseStyles(s.control),
            wrapper: parseStyles(s.wrapper),
          }
        }
        // Plain CSSProperties object used as wrapper fallback
        return { wrapper: s }
      }
      // JSON string — try to parse then re-check
      try {
        const parsed = JSON.parse(f.styles as any)
        if (parsed.label || parsed.control || parsed.wrapper) {
          return {
            label:   parseStyles(parsed.label),
            control: parseStyles(parsed.control),
            wrapper: parseStyles(parsed.wrapper),
          }
        }
        return { wrapper: parsed }
      } catch { return undefined }
    })(),
  }
}