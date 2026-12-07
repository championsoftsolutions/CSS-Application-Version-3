import { useState, useEffect, useCallback, useRef } from 'react'
import { useAuthStore } from '../../store/auth'
import { getReports, getReportData, saveReport, deleteReport } from '../../api'
import toast from 'react-hot-toast'
import ReportDesigner, { IViewData } from './ReportDesigner'

interface Report {
  iviewid:    number
  rname:      string
  rcaption:   string
  grandtotal: boolean
  rowheight:  number
  createdby:  string
  createdon:  string
  updateby:   string
  updateon:   string
}

const PAGE_SIZE = 10

export default function ReportsPage() {
  const { app: currentApp } = useAuthStore()
  const selectedApp = currentApp || ''

  const [reports, setReports]         = useState<Report[]>([])
  const [loading, setLoading]         = useState(false)
  const [search, setSearch]           = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [page, setPage]               = useState(1)
  const [checked, setChecked]         = useState<Set<number>>(new Set())

  const [sortKey, setSortKey] = useState<keyof Report>('updateon')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')

  // Designer
  const [designerOpen, setDesignerOpen]       = useState(false)
  const [designerData, setDesignerData]       = useState<Partial<IViewData> | null>(null)
  const [loadingDesigner, setLoadingDesigner] = useState(false)
  const [activeReportId, setActiveReportId]   = useState<number | null>(null)

  const loadReports = useCallback(async (app: string) => {
    if (!app) return
    setLoading(true); setPage(1); setChecked(new Set())
    try {
      const { data } = await getReports(app)
      setReports((data.reports || []).map((r: any) => ({
        ...r,
        iviewid:    r.iviewid    ?? r.iviewId,
        grandtotal: r.grandtotal ?? r.grandTotal,
        rowheight:  r.rowheight  ?? r.rowHeight,
        createdby:  r.createdby  ?? r.createdBy,
        createdon:  r.createdon  ?? r.createdOn,
        updateby:   r.updateby   ?? r.updateBy,
        updateon:   r.updateon   ?? r.updateOn,
      })))
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to load reports')
      setReports([])
    } finally { setLoading(false) }
  }, [])

  useEffect(() => { if (selectedApp) loadReports(selectedApp) }, [selectedApp, loadReports])

  // ── Open designer: New ────────────────────────────────────────────────────
  const openNew = () => {
    if (!selectedApp) { toast.error('Select an application first'); return }
    setDesignerData(null)
    setActiveReportId(null)
    setDesignerOpen(true)
  }

  // ── Open designer: Edit existing ─────────────────────────────────────────
  const openEdit = async (report: Report) => {
    if (loadingDesigner) return
    setActiveReportId(report.iviewid)
    setLoadingDesigner(true)
    try {
      const { data } = await getReportData(selectedApp, report.iviewid)
      const raw = data?.data || {}

      // cssiviews stores array/object columns as JSON strings in TEXT columns.
      // Parse them — if already an array/object (future-proofing) pass through.
      const parseJ = (v: any, fallback: any = []) => {
        if (Array.isArray(v) || (v && typeof v === 'object' && !Array.isArray(v) && fallback && !Array.isArray(fallback))) return v
        if (Array.isArray(v)) return v
        if (v && typeof v === 'object') return v
        if (typeof v === 'string' && v.trim()) {
          try { return JSON.parse(v) } catch { return fallback }
        }
        return fallback
      }

      // DB col name  →  IViewData field
      //  sqldata        sqlData
      //  columnname     column      (JSON array)
      //  paramdata      paramData   (JSON array)
      //  groupdata      groups      (JSON array)
      //  actiondata     actions     (JSON array)
      //  taskdata       tasks       (JSON array)
      //  summarydata    summary     (JSON array)
      //  props          pivot, title1/2/3  (JSON object)
      //  grandtotal     grandTotal
      //  hiddencbox     hiddenCBox
      //  rowheight      rowHeight
      //  loadformdata   loadFormData

      const props = parseJ(raw.props, {})

      setDesignerData({
        iviewId:      report.iviewid,
        rname:        raw.rname         || report.rname,
        rcaption:     raw.rcaption      || report.rcaption,
        sqlData:      raw.sqldata       || raw.sqlData       || '',
        grandTotal:   raw.grandtotal    ?? raw.grandTotal    ?? report.grandtotal,
        // Σ Position lives in props (grandtotal itself is its own DB column).
        // This mapping is built key by key, so a key left out is a key lost.
        grandTotalPos: (props?.grandTotalPos ?? raw.grandTotalPos) === 'header' ? 'header' : 'footer',
        treeLevelCol: props?.treeLevelCol ?? raw.treeLevelCol ?? '',
        treeDefaultLevel: Number(props?.treeDefaultLevel ?? raw.treeDefaultLevel) || 0,
        hiddenCBox:   raw.hiddencbox    ?? raw.hiddenCBox    ?? false,
        rowHeight:    raw.rowheight     ?? raw.rowHeight     ?? report.rowheight,
        loadFormData: raw.loadformdata  || raw.loadFormData  || '',
        paramData:    parseJ(raw.paramdata   ?? raw.paramData,   []),
        column:       parseJ(raw.columnname  ?? raw.column,      []),
        groups:       parseJ(raw.groupdata   ?? raw.groups,      []),
        actions:      parseJ(raw.actiondata  ?? raw.actions,     []),
        tasks:        parseJ(raw.taskdata    ?? raw.tasks,       []),
        summary:      parseJ(raw.summarydata ?? raw.summary,     []),
        pivot:        parseJ(raw.pivot       ?? props?.pivot,    []),
        subReports:   props?.subReports ?? (props?.subReport ? [props.subReport] : undefined),
        title1:       raw.title1  || props?.title1  || '',
        title2:       raw.title2  || props?.title2  || '',
        title3:       raw.title3  || props?.title3  || '',
        exportExcel:  props?.exportExcel  ?? raw.exportExcel  ?? false,
        showColumn:   props?.showColumn   ?? raw.showColumn   ?? false,
        autoFitColumn: props?.autoFitColumn !== undefined ? props.autoFitColumn : (raw.autoFitColumn !== false),
        filterButton:  props?.filterButton  !== undefined ? props.filterButton  : (raw.filterButton  !== false),
        altRowColor:  props?.altRowColor  ?? raw.altRowColor  ?? false,
        exportMenu:   props?.exportMenu   ?? raw.exportMenu   ?? false,
        viewToggleHidden: props?.viewToggleHidden ?? raw.viewToggleHidden ?? true,
        tableCardView: props?.tableCardView ?? raw.tableCardView ?? 'table',
        cardsPerRow: props?.cardsPerRow ?? raw.cardsPerRow ?? 1,
        cardHideEmpty: props?.cardHideEmpty ?? raw.cardHideEmpty ?? true,
        cardRowNo: props?.cardRowNo ?? raw.cardRowNo ?? false,
        cardCollapse: props?.cardCollapse ?? raw.cardCollapse ?? 'none',
        cardCollapseRow: props?.cardCollapseRow ?? raw.cardCollapseRow ?? false,
        cardsPerRowExpr: props?.cardsPerRowExpr ?? raw.cardsPerRowExpr ?? '',
        cardFullRowExpr: props?.cardFullRowExpr ?? raw.cardFullRowExpr ?? '',
        cardMergeExpr: props?.cardMergeExpr ?? raw.cardMergeExpr ?? '',
        cardTableRowExpr: props?.cardTableRowExpr ?? raw.cardTableRowExpr ?? '',
        freezeRowExpr: props?.freezeRowExpr ?? raw.freezeRowExpr ?? '',
        cardTableCaptions: props?.cardTableCaptions ?? raw.cardTableCaptions ?? '',
        cardMergeDir: props?.cardMergeDir ?? raw.cardMergeDir ?? 'row',
        cardIndicatorValue:   props?.cardIndicatorValue   ?? raw.cardIndicatorValue   ?? '',
        cardIndicatorMax:     props?.cardIndicatorMax     ?? raw.cardIndicatorMax     ?? '',
        cardIndicatorColor:   props?.cardIndicatorColor   ?? raw.cardIndicatorColor   ?? '',
        cardIndicatorBgColor: props?.cardIndicatorBgColor ?? raw.cardIndicatorBgColor ?? '',
        cardIndicatorWidth:   props?.cardIndicatorWidth   ?? raw.cardIndicatorWidth   ?? 6,
        rowColorRules: Array.isArray(props?.rowColorRules ?? raw.rowColorRules)
          ? (props?.rowColorRules ?? raw.rowColorRules)
          : [],
        paramColumn:  props?.paramColumn  ?? raw.paramColumn  ?? 0,
        pagination:   props?.pagination   ?? false,
        perPageCount: ([10,20,50,100].includes(Number(props?.perPageCount)) ? Number(props?.perPageCount) : 20) as 10|20|50|100,
        eachPageCall: props?.eachPageCall ?? false,
        grouping:     props?.grouping     ?? false,
        print:        props?.print        ?? false,
        defaultCollapse: props?.defaultCollapse ?? false,
        paraminheader: props?.paraminheader ?? false,
        paramheaderlayout: (props?.paramheaderlayout === 'top' ? 'top' : 'left') as 'left' | 'top',
        paramApplyHidden: props?.paramApplyHidden ?? false,
        columnSearch: props?.columnSearch !== false,
        gridLine:     props?.gridLine !== false,
        showPivotChart: props?.showPivotChart !== false,
        showPivot: props?.showPivot === undefined ? undefined : props.showPivot !== false,
        showChart: props?.showChart === undefined ? undefined : props.showChart !== false,
        pivotUserConfig: props?.pivotUserConfig !== false,
        chartUserConfig: props?.chartUserConfig !== false,
        defaultView: (props?.defaultView === 'pivot' || props?.defaultView === 'chart' ? props.defaultView : 'table') as 'table'|'pivot'|'chart',
        chartConfig:  props?.chartConfig ?? {},
        pivotViews: Array.isArray(props?.pivotViews) && props.pivotViews.length ? props.pivotViews : undefined,
        chartViews: Array.isArray(props?.chartViews) && props.chartViews.length ? props.chartViews : undefined,
        pivotViewsMode: (props?.pivotViewsMode === 'tabs' ? 'tabs' : 'dropdown') as 'dropdown' | 'tabs',
        chartViewsMode: (props?.chartViewsMode === 'tabs' ? 'tabs' : 'dropdown') as 'dropdown' | 'tabs',
        viewSwitch: (props?.viewSwitch === 'tabs' || props?.viewSwitch === 'onebyone' ? props.viewSwitch : 'default') as 'default' | 'onebyone' | 'tabs',
      })
      setDesignerOpen(true)
    } catch (err: any) {
      // Do NOT open the designer with list-row fields only: it would start with empty SQL,
      // columns and params, and a Save would overwrite the stored report with that blank one.
      toast.error(`Could not load report "${report.rcaption || report.rname}" — ${err?.response?.data?.message || err?.message || 'load failed'}. Try again.`)
    } finally { setLoadingDesigner(false) }
  }

  // ── Save report ───────────────────────────────────────────────────────────
  const handleSave = async (data: IViewData) => {
    const isNew = !data.iviewId
    const payload = { ...data, datafile: data }
    const { data: result } = await saveReport(selectedApp, payload)
    if (result?.status === false) throw new Error(result?.message || 'Save failed')
    toast.success(`Report "${data.rcaption}" saved!`)
    loadReports(selectedApp)
    if (isNew) { setDesignerOpen(false); setDesignerData(null) }
  }

  // ── Export selected report(s) → JSON file ─────────────────────────────────
  const handleExport = async () => {
    const targets = reports.filter(r => checked.has(r.iviewid))
    if (!targets.length) { toast.error('Select at least one report to export'); return }
    const t = toast.loading(`Exporting ${targets.length} report(s)…`)
    try {
      const out: any[] = []
      for (const r of targets) {
        const { data } = await getReportData(selectedApp, r.iviewid)
        out.push(rowToIViewData(data?.data || {}, r))
      }
      const bundle = {
        type: 'css-report-export', version: 1,
        app: selectedApp, exportedAt: new Date().toISOString(),
        reports: out,
      }
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
      const url  = URL.createObjectURL(blob)
      const a    = document.createElement('a')
      a.href = url
      a.download = out.length === 1
        ? `report_${out[0].rname || 'export'}.json`
        : `reports_${selectedApp}_${out.length}.json`
      document.body.appendChild(a); a.click(); a.remove()
      URL.revokeObjectURL(url)
      toast.success(`Exported ${out.length} report(s)`, { id: t })
    } catch {
      toast.error('Export failed', { id: t })
    }
  }

  // ── Import report(s) from JSON file → saved as NEW reports ────────────────
  const fileInputRef = useRef<HTMLInputElement>(null)
  const handleImportClick = () => {
    if (!selectedApp) { toast.error('Select an application first'); return }
    fileInputRef.current?.click()
  }
  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''   // reset so re-selecting the same file fires onChange
    if (!file) return
    const t = toast.loading('Importing…')
    try {
      const parsed = JSON.parse(await file.text())
      const list: any[] = Array.isArray(parsed) ? parsed
        : Array.isArray(parsed?.reports) ? parsed.reports
        : [parsed]
      if (!list.length) { toast.error('No reports found in file', { id: t }); return }
      let ok = 0
      for (const rep of list) {
        // Strip any id → always create a NEW report (safe across apps).
        const { iviewId: _a, iviewid: _b, ...rest } = rep
        try {
          const { data: result } = await saveReport(selectedApp, { ...rest, datafile: { ...rest } })
          if (result?.status !== false) ok++
        } catch { /* skip this one, continue */ }
      }
      toast.success(`Imported ${ok}/${list.length} report(s)`, { id: t })
      loadReports(selectedApp)
    } catch {
      toast.error('Import failed — invalid JSON file', { id: t })
    }
  }

  // ── Remove report ─────────────────────────────────────────────────────────
  const handleRemove = async (iviewid: number) => {
    await deleteReport(selectedApp, iviewid)
    toast.success('Report removed')
    setDesignerOpen(false)
    loadReports(selectedApp)
  }

  const filtered = reports.filter(r =>
    !search ||
    r.rname?.toLowerCase().includes(search.toLowerCase()) ||
    r.rcaption?.toLowerCase().includes(search.toLowerCase())
  )

  const sorted = [...filtered].sort((a, b) => {
    const av = String(a[sortKey] ?? '')
    const bv = String(b[sortKey] ?? '')
    return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av)
  })

  const toggleSort = (key: keyof Report) => {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortKey(key); setSortDir('asc') }
  }

  const sortIcon = (key: keyof Report) => {
    if (sortKey !== key) return <span style={{ color: '#d1d5db', marginLeft: 4 }}>↕</span>
    return <span style={{ color: '#0747bd', marginLeft: 4 }}>{sortDir === 'asc' ? '↑' : '↓'}</span>
  }

  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE))
  const pageData   = sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  const allChecked  = pageData.length > 0 && pageData.every(r => checked.has(r.iviewid))
  const someChecked = !allChecked && pageData.some(r => checked.has(r.iviewid))

  const fmt = (dt: string) => {
    if (!dt) return '—'
    const d = new Date(dt)
    return `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`
  }

  const toggleRow = (id: number) => setChecked(prev => {
    const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s
  })
  const toggleAll = () => {
    if (allChecked) {
      setChecked(prev => { const s = new Set(prev); pageData.forEach(r => s.delete(r.iviewid)); return s })
    } else {
      setChecked(prev => { const s = new Set(prev); pageData.forEach(r => s.add(r.iviewid)); return s })
    }
  }

  const th: React.CSSProperties = {
    padding: '10px 12px', textAlign: 'left', fontSize: 13, fontWeight: 600,
    color: '#374151', borderBottom: '2px solid #e5e7eb', background: '#fff',
    whiteSpace: 'nowrap',
  }
  const td: React.CSSProperties = {
    padding: '10px 12px', fontSize: 13, color: '#374151',
    borderBottom: '1px solid #f3f4f6', verticalAlign: 'middle',
  }

  // ── Designer open → render only designer ─────────────────────────────────
  if (designerOpen) {
    return (
      <ReportDesigner
        initialData={designerData as Partial<IViewData>}
        onClose={() => { setDesignerOpen(false); setDesignerData(null) }}
        onSave={handleSave}
        onRemove={handleRemove}
      />
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', fontFamily: "'Outfit', sans-serif" }}>

      {/* Toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
        <h2 style={{ fontWeight: 700, fontSize: 20, color: '#111827', margin: 0, whiteSpace: 'nowrap' }}>Report List</h2>
        <div className="reports-tb" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="reports-tb-search" style={{ position: 'relative' }}>
            <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#9ca3af', fontSize: 13 }}>🔍</span>
            <input
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { setSearch(searchInput); setPage(1) } }}
              placeholder="Search"
              style={{
                padding: '7px 12px 7px 32px', borderRadius: 7,
                border: '1px solid #d1d5db', background: '#fff',
                fontSize: 13, fontFamily: "'Outfit', sans-serif",
                outline: 'none', width: 160, color: '#111',
              }}
              onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
              onBlur={e => { e.currentTarget.style.borderColor = '#d1d5db'; setSearch(searchInput) }}
            />
          </div>
          {/* ── NEW button ── */}
          <ToolBtn label="+ New Report" primary onClick={openNew} />
          <ToolBtn label={`⬆ Export${checked.size ? ` (${checked.size})` : ''}`} onClick={handleExport} />
          <ToolBtn label="⬇ Import" onClick={handleImportClick} />
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={handleImportFile}
          />
          <div style={{
            padding: '7px 14px', borderRadius: 7,
            border: '1px solid #d1d5db', background: '#f9fafb',
            fontSize: 13, color: '#6b7280',
          }}>
            {reports.length} report{reports.length !== 1 ? 's' : ''}
          </div>
        </div>
      </div>

      {/* Table */}
      <div style={{
        flex: 1, background: '#fff', borderRadius: 8,
        border: '1px solid #e5e7eb', overflow: 'hidden',
        display: 'flex', flexDirection: 'column',
        boxShadow: '0 1px 3px rgba(0,0,0,.06)',
      }}>
        <div style={{ overflowX: 'auto', flex: 1 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 900 }}>
            <thead>
              <tr>
                <th style={{ ...th, width: 48, padding: '10px 8px 10px 16px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <CssCheckbox checked={allChecked} indeterminate={someChecked} onChange={toggleAll} />
                    <span style={{ fontSize: 9, color: '#9ca3af' }}>▼</span>
                  </div>
                </th>
                {([
                  ['rname',      'Name',        120],
                  ['rcaption',   'Caption',     undefined],
                  ['grandtotal', 'Grand Total', 110],
                  ['rowheight',  'Row Height',  100],
                  ['createdon',  'Created On',  160],
                  ['createdby',  'Created By',  110],
                  ['updateon',   'Updated On',  160],
                  ['updateby',   'Updated By',  110],
                ] as [keyof Report, string, number | undefined][]).map(([key, label, width]) => (
                  <th key={key}
                    style={{ ...th, width, minWidth: width ? undefined : 200, cursor: 'pointer', userSelect: 'none' }}
                    onClick={() => toggleSort(key)}
                  >
                    {label}{sortIcon(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={9} style={{ ...td, textAlign: 'center', padding: '48px', color: '#9ca3af' }}>
                  <Spinner />Loading...
                </td></tr>
              ) : !selectedApp ? (
                <tr><td colSpan={9} style={{ ...td, textAlign: 'center', padding: '48px', color: '#9ca3af' }}>No application selected</td></tr>
              ) : pageData.length === 0 ? (
                <tr><td colSpan={9} style={{ ...td, textAlign: 'center', padding: '48px', color: '#9ca3af' }}>No reports found</td></tr>
              ) : pageData.map(report => (
                <tr key={report.iviewid}
                  style={{ cursor: 'default', transition: 'background .1s' }}
                  onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f9fafb'}
                  onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}
                >
                  <td style={{ ...td, padding: '10px 8px 10px 16px', width: 48 }}>
                    <CssCheckbox checked={checked.has(report.iviewid)} onChange={() => toggleRow(report.iviewid)} />
                  </td>
                  <td style={{ ...td, fontFamily: "'JetBrains Mono', monospace", fontSize: 12, color: '#6b7280' }}>
                    {report.rname}
                  </td>
                  {/* Caption — clickable → opens designer */}
                  <td style={{ ...td }}>
                    <span
                      style={{ color: '#0747bd', cursor: loadingDesigner ? 'wait' : 'pointer' }}
                      onMouseEnter={e => e.currentTarget.style.textDecoration = 'underline'}
                      onMouseLeave={e => e.currentTarget.style.textDecoration = 'none'}
                      onClick={() => openEdit(report)}
                    >
                      {report.rcaption}
                      {loadingDesigner && activeReportId === report.iviewid && (
                        <span style={{ marginLeft: 6, fontSize: 11, color: '#9ca3af' }}>loading...</span>
                      )}
                    </span>
                  </td>
                  <td style={{ ...td }}>
                    {report.grandtotal
                      ? <span style={{ padding: '2px 8px', borderRadius: 100, background: '#f0fdf4', color: '#16a34a', border: '1px solid #bbf7d0', fontSize: 11, fontWeight: 600 }}>Σ Yes</span>
                      : <span style={{ color: '#d1d5db', fontSize: 12 }}>No</span>
                    }
                  </td>
                  <td style={{ ...td, fontSize: 12, color: '#6b7280', fontFamily: "'JetBrains Mono', monospace" }}>
                    {report.rowheight ? `${report.rowheight}px` : '—'}
                  </td>
                  <td style={{ ...td, fontSize: 12, color: '#6b7280', fontFamily: "'JetBrains Mono', monospace" }}>{fmt(report.createdon)}</td>
                  <td style={{ ...td, color: '#6b7280' }}>{report.createdby || '—'}</td>
                  <td style={{ ...td, fontSize: 12, color: '#6b7280', fontFamily: "'JetBrains Mono', monospace" }}>{fmt(report.updateon)}</td>
                  <td style={{ ...td, color: '#6b7280' }}>{report.updateby || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 4, padding: '10px 16px', borderTop: '1px solid #f3f4f6' }}>
            <PageBtn label="‹" disabled={page === 1} onClick={() => setPage(p => p - 1)} />
            {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
              <PageBtn key={p} label={String(p)} active={p === page} onClick={() => setPage(p)} />
            ))}
            <PageBtn label="›" disabled={page === totalPages} onClick={() => setPage(p => p + 1)} />
          </div>
        )}
      </div>

      <style>{`
        @keyframes spin { to { transform: rotate(360deg) } }
        /* phones: toolbar wraps — full-width search, then the buttons */
        @media (max-width: 767px) {
          .reports-tb { width: 100%; }
          .reports-tb-search { flex: 1 1 100%; }
          .reports-tb-search input { width: 100% !important; box-sizing: border-box; }
        }
      `}</style>
    </div>
  )
}

// ── Shared components ─────────────────────────────────────────────────────────
// ── Convert a raw cssiviews DB row → IViewData (for export). Mirrors openEdit. ──
function rowToIViewData(raw: any, report: any): any {
  const parseJ = (v: any, fallback: any = []) => {
    if (Array.isArray(v)) return v
    if (v && typeof v === 'object') return v
    if (typeof v === 'string' && v.trim()) { try { return JSON.parse(v) } catch { return fallback } }
    return fallback
  }
  const props = parseJ(raw.props, {})
  return {
    rname:        raw.rname        || report?.rname,
    rcaption:     raw.rcaption     || report?.rcaption,
    sqlData:      raw.sqldata      || raw.sqlData      || '',
    grandTotal:   raw.grandtotal   ?? raw.grandTotal   ?? report?.grandtotal,
    grandTotalPos: (props?.grandTotalPos ?? raw.grandTotalPos) === 'header' ? 'header' : 'footer',
    treeLevelCol: props?.treeLevelCol ?? raw.treeLevelCol ?? '',
    treeDefaultLevel: Number(props?.treeDefaultLevel ?? raw.treeDefaultLevel) || 0,
    hiddenCBox:   raw.hiddencbox   ?? raw.hiddenCBox   ?? false,
    rowHeight:    raw.rowheight    ?? raw.rowHeight    ?? report?.rowheight,
    loadFormData: raw.loadformdata || raw.loadFormData || '',
    paramData:    parseJ(raw.paramdata   ?? raw.paramData,   []),
    column:       parseJ(raw.columnname  ?? raw.column,      []),
    groups:       parseJ(raw.groupdata   ?? raw.groups,      []),
    actions:      parseJ(raw.actiondata  ?? raw.actions,     []),
    tasks:        parseJ(raw.taskdata    ?? raw.tasks,       []),
    summary:      parseJ(raw.summarydata ?? raw.summary,     []),
    pivot:        parseJ(raw.pivot       ?? props?.pivot,    []),
    subReports:   props?.subReports ?? (props?.subReport ? [props.subReport] : undefined),
    title1:       raw.title1 || props?.title1 || '',
    title2:       raw.title2 || props?.title2 || '',
    title3:       raw.title3 || props?.title3 || '',
    exportExcel:   props?.exportExcel   ?? raw.exportExcel   ?? false,
    showColumn:    props?.showColumn    ?? raw.showColumn    ?? false,
    autoFitColumn: props?.autoFitColumn !== undefined ? props.autoFitColumn : (raw.autoFitColumn !== false),
    filterButton:  props?.filterButton  !== undefined ? props.filterButton  : (raw.filterButton  !== false),
    altRowColor:   props?.altRowColor   ?? raw.altRowColor   ?? false,
    exportMenu:    props?.exportMenu    ?? raw.exportMenu    ?? false,
    viewToggleHidden: props?.viewToggleHidden ?? raw.viewToggleHidden ?? true,
    tableCardView: props?.tableCardView ?? raw.tableCardView ?? 'table',
    cardsPerRow: props?.cardsPerRow ?? raw.cardsPerRow ?? 1,
    cardHideEmpty: props?.cardHideEmpty ?? raw.cardHideEmpty ?? true,
    cardRowNo: props?.cardRowNo ?? raw.cardRowNo ?? false,
    cardCollapse: props?.cardCollapse ?? raw.cardCollapse ?? 'none',
    cardCollapseRow: props?.cardCollapseRow ?? raw.cardCollapseRow ?? false,
    cardsPerRowExpr: props?.cardsPerRowExpr ?? raw.cardsPerRowExpr ?? '',
    cardFullRowExpr: props?.cardFullRowExpr ?? raw.cardFullRowExpr ?? '',
    cardMergeExpr: props?.cardMergeExpr ?? raw.cardMergeExpr ?? '',
    cardTableRowExpr: props?.cardTableRowExpr ?? raw.cardTableRowExpr ?? '',
    freezeRowExpr: props?.freezeRowExpr ?? raw.freezeRowExpr ?? '',
    cardTableCaptions: props?.cardTableCaptions ?? raw.cardTableCaptions ?? '',
    cardMergeDir: props?.cardMergeDir ?? raw.cardMergeDir ?? 'row',
    cardIndicatorValue:   props?.cardIndicatorValue   ?? raw.cardIndicatorValue   ?? '',
    cardIndicatorMax:     props?.cardIndicatorMax     ?? raw.cardIndicatorMax     ?? '',
    cardIndicatorColor:   props?.cardIndicatorColor   ?? raw.cardIndicatorColor   ?? '',
    cardIndicatorBgColor: props?.cardIndicatorBgColor ?? raw.cardIndicatorBgColor ?? '',
    cardIndicatorWidth:   props?.cardIndicatorWidth   ?? raw.cardIndicatorWidth   ?? 6,
    rowColorRules: Array.isArray(props?.rowColorRules ?? raw.rowColorRules)
      ? (props?.rowColorRules ?? raw.rowColorRules)
      : [],
    paramColumn:   props?.paramColumn   ?? raw.paramColumn   ?? 0,
    pagination:    props?.pagination    ?? false,
    perPageCount:  [10,20,50,100].includes(Number(props?.perPageCount)) ? Number(props?.perPageCount) : 20,
    eachPageCall:  props?.eachPageCall  ?? false,
    grouping:      props?.grouping      ?? false,
    print:         props?.print         ?? false,
    defaultCollapse: props?.defaultCollapse ?? false,
    paraminheader: props?.paraminheader  ?? false,
    paramheaderlayout: (props?.paramheaderlayout === 'top' ? 'top' : 'left') as 'left' | 'top',
    paramApplyHidden: props?.paramApplyHidden ?? false,
    columnSearch: props?.columnSearch !== false,
    gridLine:     props?.gridLine !== false,
    showPivotChart: props?.showPivotChart !== false,
    showPivot: props?.showPivot === undefined ? undefined : props.showPivot !== false,
    showChart: props?.showChart === undefined ? undefined : props.showChart !== false,
    pivotUserConfig: props?.pivotUserConfig !== false,
    chartUserConfig: props?.chartUserConfig !== false,
    defaultView: (props?.defaultView === 'pivot' || props?.defaultView === 'chart' ? props.defaultView : 'table') as 'table'|'pivot'|'chart',
    chartConfig:  props?.chartConfig ?? {},
    pivotViews: Array.isArray(props?.pivotViews) && props.pivotViews.length ? props.pivotViews : undefined,
    chartViews: Array.isArray(props?.chartViews) && props.chartViews.length ? props.chartViews : undefined,
    pivotViewsMode: (props?.pivotViewsMode === 'tabs' ? 'tabs' : 'dropdown') as 'dropdown' | 'tabs',
    chartViewsMode: (props?.chartViewsMode === 'tabs' ? 'tabs' : 'dropdown') as 'dropdown' | 'tabs',
    viewSwitch: (props?.viewSwitch === 'tabs' || props?.viewSwitch === 'onebyone' ? props.viewSwitch : 'default') as 'default' | 'onebyone' | 'tabs',
  }
}

function ToolBtn({ label, primary, onClick }: { label: string; primary?: boolean; onClick: () => void }) {
  const [hover, setHover] = useState(false)
  return (
    <button onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        padding: '7px 14px', borderRadius: 7, cursor: 'pointer', fontSize: 13,
        fontWeight: primary ? 600 : 500, fontFamily: "'Outfit', sans-serif",
        border: primary ? 'none' : '1px solid #d1d5db',
        background: primary ? (hover ? '#0636a0' : '#0747bd') : (hover ? '#f9fafb' : '#fff'),
        color: primary ? '#fff' : '#374151',
        transition: 'all .15s', whiteSpace: 'nowrap',
        boxShadow: primary ? '0 1px 6px rgba(7,71,189,.25)' : 'none',
      }}
    >{label}</button>
  )
}

function CssCheckbox({ checked, indeterminate, onChange }: {
  checked: boolean; indeterminate?: boolean; onChange: () => void
}) {
  const active = checked || indeterminate
  return (
    <div onClick={onChange} style={{
      width: 16, height: 16, borderRadius: 4, cursor: 'pointer', flexShrink: 0,
      border: `1.5px solid ${active ? '#0747bd' : '#d1d5db'}`,
      background: active ? '#0747bd' : '#fff',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      transition: 'all .12s',
    }}>
      {checked && !indeterminate && (
        <svg width="9" height="7" viewBox="0 0 9 7" fill="none">
          <path d="M1 3.5L3.5 6L8 1" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      )}
      {indeterminate && (
        <svg width="8" height="2" viewBox="0 0 8 2" fill="none">
          <path d="M1 1H7" stroke="#fff" strokeWidth="1.8" strokeLinecap="round"/>
        </svg>
      )}
    </div>
  )
}

function PageBtn({ label, active, disabled, onClick }: { label: string; active?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} disabled={disabled} style={{
      width: 30, height: 30, borderRadius: 6, border: 'none',
      background: active ? '#0747bd' : 'transparent',
      color: active ? '#fff' : disabled ? '#d1d5db' : '#6b7280',
      fontWeight: active ? 700 : 400, fontSize: 13,
      cursor: disabled ? 'default' : 'pointer',
      fontFamily: "'Outfit', sans-serif",
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>{label}</button>
  )
}

function Spinner() {
  return (
    <span style={{
      display: 'inline-block', width: 13, height: 13, marginRight: 6,
      border: '2px solid #e5e7eb', borderTopColor: '#0747bd',
      borderRadius: '50%', animation: 'spin .7s linear infinite',
      verticalAlign: 'middle',
    }} />
  )
}