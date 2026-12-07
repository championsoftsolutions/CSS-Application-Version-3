import { useState, useEffect, useRef } from 'react'
import type { AxiosInstance } from 'axios'
import ChatbotChart, { chartColumns, toNum as chartNum, type ChatView, type ChatChartCfg } from './ChatbotChart'

interface ChatSlot {
  id: string; label: string; keywords: string[]; sql: string; hint: string; msgTemplate?: string
  /** page to open from the answer ("Open report"): the report / screen name and its kind */
  linkPage?: string; linkType?: 'report' | 'screen'; linkLabel?: string
  chart?: ChatChartCfg
  mainLabel?: string
  /** row click → another query of this (or another) slot with the row's column value */
  drill?: DrillCfg
  /** sub queries picked by the words after the slot keyword (server decides; we only need template / link) */
  subs?: Array<{ id: string; label?: string; keywords?: string[]; sql?: string; msgTemplate?: string; fallback?: boolean
                 linkPage?: string; linkType?: 'report' | 'screen'; linkLabel?: string; chart?: ChatChartCfg; drill?: DrillCfg }>
}
interface DrillCfg { to?: string; slot?: string; column?: string }   // to: '__main__' or a sub query id
interface ChatbotConfig {
  enabled: boolean; botName: string; welcome: string; noMatchMsg: string; slots: ChatSlot[]
  recordLookup?: { on?: boolean }   // the server has a Record lookup SQL ("load …" command)
  tamilWords?: Array<{ ta: string; en: string }>   // css-admin's extra Tamil → English words (tried before the built-in list)
}
interface Message {
  id: string; role: 'user' | 'bot'
  text?: string; rows?: any[]; headers?: string[]; slotLabel?: string; slotKeyword?: string
  error?: boolean; loading?: boolean
  link?: { page: string; type: 'report' | 'screen'; label: string; params?: Record<string, any> }
  /** AI insight: offered when the server says so; `ask` re-runs the same question on the server */
  ai?: { ask: { keyword: string; slotId: string; subId?: string }; state: 'idle' | 'loading' | 'done' | 'error'; text?: string }
  /** guided mode: the slot's options as buttons ("Payable" → Summary / Party Wise / Today …) */
  choices?: { slotId: string; slotLabel: string; items: Array<{ id: string; label: string; needsText?: boolean; ask?: string; suggest?: boolean }>; period?: Period }
  /** date period the answer is for ("as on 31-10-2026"), carried to follow-up questions */
  period?: Period
  /** row click → this query with the row's `column` value */
  drill?: { slotId: string; to: string; column: string; label: string }
  /** "open …" matched several reports — buttons to pick one */
  pageChoices?: Array<{ page: string; caption: string; type: 'report' | 'screen' | 'page'; params?: Record<string, any>; lcate?: 'open' | 'load' | 'new'; print?: boolean }>
  /** table answers: shown as table or chart (default from the slot / sub query's chart setting) */
  view?: ChatView
  chartCfg?: ChatChartCfg
  /** read aloud instead of the text (record details: "APAY/5, Advance Payment, Bank A/c, amount 29,700.00, Approved") */
  speak?: string
  /** "today summary": one chip per line (click = that query's answer) */
  summaryChips?: Array<{ slotId: string; subId: string; label: string; count: number }>
  /** a follow-up filter / sort of an earlier answer ("above 1 lakh", "top 5") — that answer's id, for "show all" */
  filterOf?: string
}

interface Period { from: string; to: string; label: string }

// Table / Bar / Line / Pie switch (inline answer and full view)
function ViewSwitch({ value, onChange, primary, compact }: { value: ChatView; onChange: (v: ChatView) => void; primary: string; compact?: boolean }) {
  const opts: Array<[ChatView, string, string]> = [['table', '▦', 'Table'], ['bar', '▮▮', 'Bar chart'], ['line', '〽', 'Line chart'], ['pie', '◔', 'Pie chart']]
  return (
    <div role="group" aria-label="View as" style={{ display:'flex', gap:2, padding: compact ? '3px 6px' : 0, background: compact ? '#f8fafc' : 'transparent',
      borderBottom: compact ? '1px solid #eef0f4' : 'none', justifyContent: compact ? 'flex-end' : 'flex-start' }}>
      {opts.map(([v, icon, label]) => (
        <button key={v} type="button" onClick={e => { e.stopPropagation(); onChange(v) }} title={label} aria-label={label} aria-pressed={value === v}
          style={{ minWidth: compact ? 26 : 30, height: compact ? 20 : 24, padding:'0 6px', borderRadius:5, cursor:'pointer', fontSize: compact ? 10 : 11,
            border:`1px solid ${value === v ? primary : '#e5e7eb'}`, background: value === v ? primary : '#fff', color: value === v ? '#fff' : '#4b5563', lineHeight:1 }}>
          {icon}{!compact && <span style={{ marginLeft:4 }}>{label.replace(' chart', '')}</span>}
        </button>
      ))}
    </div>
  )
}

const uid = () => Math.random().toString(36).slice(2, 9)

// ── தமிழ் voice: spoken Tamil → the English words the chatbot knows ("செலுத்த வேண்டியது" → payable); other Tamil words
// (names) are written in English letters ("வெற்றி" → vetri) so the name search still finds them
const TA_WORDS: Array<[string, string]> = [
  ['செலுத்த வேண்டியவை', 'payable'], ['செலுத்த வேண்டியது', 'payable'], ['செலுத்த வேண்டிய', 'payable'], ['பேயபிள்', 'payable'], ['பேயபில்', 'payable'],
  ['பெற வேண்டியவை', 'receivable'], ['பெற வேண்டியது', 'receivable'], ['வர வேண்டியது', 'receivable'], ['ரிசீவபிள்', 'receivable'], ['ரிசிவபிள்', 'receivable'],
  ['லாப நஷ்டம்', 'profit and loss'], ['லாபம்', 'profit'], ['நஷ்டம்', 'loss'], ['ட்ரையல் பேலன்ஸ்', 'trial balance'], ['இருப்பு நிலை', 'balance sheet'],
  ['லெட்ஜர்', 'ledger'], ['லெஜர்', 'ledger'], ['கணக்கு', 'ledger'], ['இருப்பு', 'balance'], ['பேலன்ஸ்', 'balance'], ['அறிக்கை', 'statement'], ['ஸ்டேட்மென்ட்', 'statement'],
  ['ஜிஎஸ்டி', 'gst'], ['ஜி எஸ் டி', 'gst'], ['டிடிஎஸ்', 'tds'], ['டி டி எஸ்', 'tds'], ['வவுச்சர்', 'voucher'], ['பில்கள்', 'bills'], ['பில்', 'bill'],
  ['பார்ட்டி', 'party'], ['வாரியாக', 'wise'], ['வைஸ்', 'wise'], ['அட்வான்ஸ் பேமென்ட்', 'advance payment'], ['பேமென்ட்', 'payment'], ['ரசீது', 'receipt'],
  ['ரொக்கம்', 'cash'], ['கேஷ்', 'cash'], ['வங்கி', 'bank'], ['பேங்க்', 'bank'], ['விற்பனை', 'sales'], ['சேல்ஸ்', 'sales'], ['கொள்முதல்', 'purchase'], ['பர்சேஸ்', 'purchase'],
  ['திறக்கவும்', 'open'], ['திற', 'open'], ['ஓபன்', 'open'], ['ஏற்றவும்', 'load'], ['ஏற்று', 'load'], ['லோட்', 'load'], ['அச்சிடவும்', 'print'], ['அச்சிடு', 'print'], ['பிரிண்ட்', 'print'],
  ['புதிய', 'new'], ['நியூ', 'new'], ['ஒப்பிடு', 'compare'], ['கம்பேர்', 'compare'], ['நிலை', 'status'], ['ஸ்டேட்டஸ்', 'status'], ['விவரங்கள்', 'details'], ['விவரம்', 'details'],
  ['அடுத்தது', 'next'], ['அடுத்த', 'next'], ['முந்தையது', 'previous'], ['முந்தைய', 'previous'], ['கடைசி', 'last'], ['லாஸ்ட்', 'last'],
  ['போன மாதம்', 'last month'], ['கடந்த மாதம்', 'last month'], ['போன வருடம்', 'last year'], ['கடந்த ஆண்டு', 'last year'], ['இந்த மாதம்', 'this month'],
  ['இன்றைய சுருக்கம்', 'today summary'], ['தினசரி சுருக்கம்', 'daily summary'], ['சுருக்கம்', 'summary'], ['இன்றைய', 'today'],
  ['எக்செல்', 'excel'], ['எக்ஸல்', 'excel'], ['பிடிஎஃப்', 'pdf'], ['பி டி எஃப்', 'pdf'], ['பதிவிறக்கு', 'download'], ['பதிவிறக்கம்', 'download'], ['டவுன்லோட்', 'download'],
  ['அதிகமாக', 'above'], ['மேல்', 'above'], ['மேலே', 'above'], ['குறைவாக', 'below'], ['கீழ்', 'below'], ['கீழே', 'below'], ['மட்டும்', 'only'],
  ['லட்ச', 'lakh'], ['கோடி', 'crore'], ['ஆயிர', 'thousand'], ['வரிசைப்படுத்து', 'sort by'], ['அதிகபட்ச', 'top'], ['எல்லாம்', 'all'], ['அனைத்தும்', 'all'],
  ['நேற்று', 'yesterday'], ['இன்று', 'today'], ['ஸ்லாஷ்', 'slash'], ['ரூபாய்', 'rupees'],
  ['ஏ பே', 'a pay'], ['பி பே', 'b pay'], ['பே', 'pay'], ['ப்ரோ', 'pro'], ['புரோ', 'pro'], ['ஏ', 'a'], ['பி', 'b'],
  ['ஒன்று', '1'], ['இரண்டு', '2'], ['மூன்று', '3'], ['நான்கு', '4'], ['ஐந்து', '5'], ['ஆறு', '6'], ['ஏழு', '7'], ['எட்டு', '8'], ['ஒன்பது', '9'], ['பத்து', '10'],
].sort((a, b) => b[0].length - a[0].length) as Array<[string, string]>
const TA_CONS: Record<string, string> = { 'க': 'k', 'ங': 'ng', 'ச': 's', 'ஞ': 'nj', 'ட': 't', 'ண': 'n', 'த': 'th', 'ந': 'n', 'ப': 'p', 'ம': 'm', 'ய': 'y', 'ர': 'r',
  'ல': 'l', 'வ': 'v', 'ழ': 'zh', 'ள': 'l', 'ற': 'r', 'ன': 'n', 'ஜ': 'j', 'ஷ': 'sh', 'ஸ': 's', 'ஹ': 'h' }
const TA_VOW: Record<string, string> = { 'அ': 'a', 'ஆ': 'aa', 'இ': 'i', 'ஈ': 'ee', 'உ': 'u', 'ஊ': 'oo', 'எ': 'e', 'ஏ': 'e', 'ஐ': 'ai', 'ஒ': 'o', 'ஓ': 'o', 'ஔ': 'au' }
const TA_SIGN: Record<string, string> = { 'ா': 'aa', 'ி': 'i', 'ீ': 'ee', 'ு': 'u', 'ூ': 'oo', 'ெ': 'e', 'ே': 'e', 'ை': 'ai', 'ொ': 'o', 'ோ': 'o', 'ௌ': 'au' }
const taLatin = (w: string) => {
  let out = ''
  const s = w.replace(/ற்ற/g, '\u0001')                       // "ற்ற" sounds "tr" (வெற்றி → vetri)
  for (let i = 0; i < s.length; i++) {
    const c = s[i], nx = s[i + 1]
    if (c === '\u0001') { out += 'tr'; if (!(nx in TA_SIGN) && nx !== '்') out += 'a'; continue }
    if (c in TA_VOW) { out += TA_VOW[c]; continue }
    if (c in TA_CONS) { out += TA_CONS[c]; if (nx === '்') { i++; continue } if (!(nx in TA_SIGN)) out += 'a'; continue }
    if (c in TA_SIGN) { out += TA_SIGN[c]; continue }
    out += c
  }
  // as names are written in English: long vowels single, k between vowels g (காவேரி → kaveri, முருகன் → murugan)
  return out.replace(/a$/, '').replace(/aa/g, 'a').replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/([aeiou])k(?=[aeiou])/g, '$1g')
}
// extra = css-admin's Tamil words for this app (tried first, longest first)
function taReplace(text: string, extra: Array<{ ta: string; en: string }> = []): string {
  let t = ` ${text.replace(/\s+/g, ' ').trim()} `
  const own = extra.map(w => [String(w?.ta || '').replace(/\s+/g, ' ').trim(), String(w?.en || '').trim()] as [string, string])
    .filter(([ta, en]) => ta && en).sort((a, b) => b[0].length - a[0].length)
  // phrases (with a space) anywhere; one word = a whole word, or (3+ letters) the start of one: "பில்களை" → bills
  for (const [ta, en] of [...own, ...TA_WORDS]) {
    if (ta.includes(' ')) t = t.split(` ${ta} `).join(` ${en} `)
    else t = t.split(' ').map(w => w === ta || (ta.length >= 3 && w.startsWith(ta)) ? en : w).join(' ')
  }
  return t
}
// Tamil words no list knew (written in English letters instead) — "காவேரி=kaveri"; sent with a question the chatbot did not
// understand, so css-admin → Chatbot → Usage can list them to add as Tamil words
function tamilUnknown(text: string, extra: Array<{ ta: string; en: string }> = []): string[] {
  const ws = taReplace(text, extra).match(/[\u0B80-\u0BFF]+/g) || []
  return [...new Set(ws)].slice(0, 10).map(w => `${w}=${taLatin(w)}`)
}
function tamilToQuery(text: string, extra: Array<{ ta: string; en: string }> = []): string {
  const t = taReplace(text, extra)
  const en = t.replace(/[\u0B80-\u0BFF]+/g, w => taLatin(w)).replace(/\s+/g, ' ').trim()
  // Tamil puts the verb last ("\u0B95\u0B9F\u0BC8\u0B9A\u0BBF \u0B85\u0B9F\u0BCD\u0BB5\u0BBE\u0BA9\u0BCD\u0BB8\u0BCD \u0BAA\u0BC7\u0BAE\u0BC6\u0BA9\u0BCD\u0B9F\u0BCD \u0BA4\u0BBF\u0BB1") \u2014 the chatbot reads commands first: "open last advance payment"
  return en.replace(/^(.+?)\s+(open|load|print|new|status|details)$/i, '$2 $1')
}

interface Props {
  open: boolean; onClose: () => void; onOpen: () => void
  app: string; apiInstance: AxiosInstance; currentUser?: string; primary?: string
  appVars?: Record<string, any>
  /** which edge to sit on — follows the menu, so the two never overlap */
  side?: 'left' | 'right'
  /** opens a report / screen as a tab — shows the "Open report" button under answers whose slot has a link */
  onOpenPage?: (type: 'report' | 'screen' | 'page', name: string, params?: Record<string, any>, lcate?: 'open' | 'load' | 'new') => void
  /** the menu pages this user can open — for "open <report name>" */
  /** menu pages the user may open: screens, reports, and 'page' = a dashboard / cView / composite page (opened like its menu item) */
  pages?: Array<{ page: string; caption: string; type: 'report' | 'screen' | 'page' }>
}

export default function ChatbotPanel({ open, onClose, onOpen, app, apiInstance, currentUser, primary = '#0747bd', appVars = {}, side = 'right', onOpenPage, pages = [] }: Props) {
  const onLeft = side === 'left'
  const [config,   setConfig]   = useState<ChatbotConfig | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [input,    setInput]    = useState('')
  const [busy,         setBusy]         = useState(false)
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null)
  const [suggest,      setSuggest]      = useState<string[]>([])
  const [suggestIdx,   setSuggestIdx]   = useState(0)
  const [popup, setPopup] = useState<{ rows: any[]; headers: string[]; slotLabel: string; keyword?: string; link?: Message['link']; view?: ChatView; chartCfg?: ChatChartCfg; src?: Message } | null>(null)
  // full view sort: click a header → ascending, again → descending, again → original order
  const [pSort, setPSort] = useState<{ col: string; dir: 'asc' | 'desc' } | null>(null)
  // full view grouping: columns dragged into the group bar (in order), collapsed group keys, drag-over highlight
  const [pGroup, setPGroup] = useState<string[]>([])
  const [pCollapsed, setPCollapsed] = useState<Set<string>>(new Set())
  const [pDragOver, setPDragOver] = useState(false)
  const [pView, setPView] = useState<ChatView>('table')
  // what the full view currently shows (sorted rows) — read by Excel / Copy
  const pShown = useRef<{ rows: any[]; hdrs: string[]; num: Set<string>; sum: string[] }>({ rows: [], hdrs: [], num: new Set(), sum: [] })
  const [copied, setCopied] = useState(false)
  const shownAoa = () => {
    const { rows, hdrs, num, sum } = pShown.current
    const asCell = (h: string, v: any) => num.has(h) && v !== null && v !== undefined && String(v).trim() !== '' ? chartNum(v) : (v ?? '')
    const aoa: any[][] = [hdrs, ...rows.map(r => hdrs.map(h => asCell(h, r[h])))]
    if (sum.length && rows.length > 1) aoa.push(hdrs.map((h, i) => i === 0 ? 'Total' : sum.includes(h) ? rows.reduce((s, r) => s + chartNum(r[h]), 0) : ''))
    return aoa
  }
  // ⬇ a table as an Excel or PDF file — aoa = header row + rows (numbers as numbers; a first cell "Total" row is bold in the PDF)
  const downloadAoa = async (aoa: any[][], title: string, kind: 'xlsx' | 'pdf') => {
    const name = `${(title || 'chatbot').replace(/[^\w.-]+/g, '_')}_${new Date().toISOString().slice(0, 10)}`
    const hdrs = (aoa[0] || []).map(h => String(h ?? ''))
    const body = aoa.slice(1)
    if (kind === 'xlsx') {
      const XLSX = await import('xlsx')
      const ws = XLSX.utils.aoa_to_sheet(aoa)
      ws['!cols'] = hdrs.map((h, i) => ({ wch: Math.min(40, Math.max(10, h.length + 2, ...body.slice(0, 200).map(r => String(r[i] ?? '').length + 1))) }))
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, (title || 'Result').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31))
      XLSX.writeFile(wb, `${name}.xlsx`)
      return
    }
    const { jsPDF } = await import('jspdf')
    const doc = new jsPDF({ orientation: hdrs.length > 5 ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' })
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 32, RH = 15
    const cell = (v: any) => typeof v === 'number' ? v.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : String(v ?? '')
    const isNumCol = hdrs.map((_, i) => body.some(r => typeof r[i] === 'number'))
    const want = hdrs.map((h, i) => Math.min(40, Math.max(h.length, ...body.slice(0, 200).map(r => cell(r[i]).length))) + 2)
    const sumW = want.reduce((a, b) => a + b, 0) || 1
    const cw = want.map(w => (W - 2 * M) * w / sumW)
    const fit = (t: string, w: number) => { let x = t; while (x && doc.getTextWidth(x) > w - 6) x = x.slice(0, -1); return x.length < t.length ? x.slice(0, -1) + '…' : x }
    let y = M
    doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.text(title || 'Result', M, y + 4)
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.text(new Date().toLocaleString('en-IN'), W - M, y + 4, { align: 'right' })
    y += 16
    const row = (vals: any[], head: boolean, bold: boolean) => {
      if (y + RH > H - M) { doc.addPage(); y = M; if (!head) row(hdrs, true, true) }
      if (head) { doc.setFillColor(238, 241, 246); doc.rect(M, y, W - 2 * M, RH, 'F') }
      doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(8)
      let x = M
      vals.forEach((v, i) => {
        const t = fit(cell(v), cw[i])
        if (isNumCol[i] && !head) doc.text(t, x + cw[i] - 3, y + 10.5, { align: 'right' }); else doc.text(t, x + 3, y + 10.5)
        x += cw[i]
      })
      doc.setDrawColor(226, 232, 240); doc.line(M, y + RH, W - M, y + RH)
      y += RH
    }
    row(hdrs, true, true)
    body.forEach(r => row(hdrs.map((_, i) => r[i]), false, /^\s*(grand\s+)?total\b/i.test(String(r[0] ?? ''))))
    doc.save(`${name}.pdf`)
  }
  // an answer's rows → aoa (numeric columns as numbers)
  const rowsAoa = (rows: any[], headers?: string[]) => {
    const hdrs = headers?.length ? headers : Object.keys(rows[0] || {})
    const num = numColsOf(rows, hdrs)
    return [hdrs, ...rows.map(r => hdrs.map(h => num.has(h) && r[h] != null && String(r[h]).trim() !== '' ? chartNum(r[h]) : (r[h] ?? '')))]
  }
  // ⬇ Excel / PDF in the full view: the rows as shown (sort order), numbers as numbers, with the Total row
  const exportExcel = (kind: 'xlsx' | 'pdf' = 'xlsx') => { if (popup) void downloadAoa(shownAoa(), popup.slotLabel || 'Result', kind) }
  // ⧉ Copy: tab-separated, pastes straight into Excel / Sheets
  const copyRows = async () => {
    const tsv = shownAoa().map(r => r.map(c => String(c ?? '').replace(/[\t\n]+/g, ' ')).join('\t')).join('\n')
    let ok = false
    try { await navigator.clipboard.writeText(tsv); ok = true } catch { /* clipboard API blocked (http / iframe) */ }
    if (!ok) {   // older browsers / blocked API: copy through a hidden textarea
      const ta = document.createElement('textarea')
      ta.value = tsv; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0'
      document.body.appendChild(ta); ta.select()
      try { ok = document.execCommand('copy') } catch { ok = false }
      ta.remove()
    }
    if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1500) }
  }
  useEffect(() => { setPSort(null); setPGroup([]); setPCollapsed(new Set()); setPView(popup?.view || 'table') }, [popup])
  // Esc closes the full view
  useEffect(() => {
    if (!popup) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPopup(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [popup])
  const inputRef  = useRef<HTMLInputElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open || !app) return
    apiInstance.get(`/api/chatbot/${app}/config`).then(r => {
      const cfg: ChatbotConfig | null = r.data?.config
      if (!cfg) return
      setConfig(cfg)
      if (messages.length === 0)
        setMessages([{ id: uid(), role: 'bot', text: cfg.welcome }])
    }).catch(() => {})
  }, [open, app])

  useEffect(() => {
    if (!open) return
    setTimeout(() => {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
      inputRef.current?.focus()
    }, 120)
  }, [messages, open])

  // ✨ AI Insight: the server re-runs the same question and asks Claude about the result
  const askInsight = async (msgId: string) => {
    const msg = messages.find(m => m.id === msgId)
    if (!msg?.ai || msg.ai.state === 'loading') return
    const setAi = (ai: Message['ai']) => setMessages(prev => prev.map(m => m.id === msgId ? { ...m, ai } : m))
    setAi({ ...msg.ai, state: 'loading', text: undefined })
    try {
      const r = await apiInstance.post(`/api/chatbot/${app}/insight`, {
        keyword: msg.ai.ask.keyword, slotId: msg.ai.ask.slotId, subId: msg.ai.ask.subId,
        params: { ...appVars, username: currentUser ?? '' },
      })
      const d = r.data
      setAi({ ...msg.ai, state: d?.status ? 'done' : 'error', text: d?.status ? d.insight : (d?.message || 'AI insight failed.') })
    } catch (e: any) {
      setAi({ ...msg.ai, state: 'error', text: e?.response?.status === 401 ? 'Session expired — please log in again.' : (e?.response?.data?.message || 'AI insight failed.') })
    }
  }

  // guided option that needs text (e.g. "Bill Details" → party name): the next message goes to it
  const [pending, setPending] = useState<{ slotId: string; subId: string; label: string; slotLabel: string; suggest?: boolean; period?: Period } | null>(null)
  // value suggestions for the asked text (ledger / party name or code) — from the option's Suggestion SQL
  const [valSug, setValSug] = useState<Array<{ value: string; label: string }>>([])
  const [valIdx, setValIdx] = useState(-1)
  const sugSeq = useRef(0)
  useEffect(() => {
    if (!pending?.suggest) { setValSug([]); setValIdx(-1); return }
    const seq = ++sugSeq.current
    const t = setTimeout(() => {
      apiInstance.post(`/api/chatbot/${app}/suggest`, {
        slotId: pending.slotId, subId: pending.subId, text: input, params: { ...appVars, username: currentUser ?? '' },
      }).then(r => { if (seq === sugSeq.current) { setValSug(r.data?.items || []); setValIdx(-1) } })
        .catch(() => { if (seq === sugSeq.current) setValSug([]) })
    }, input ? 200 : 0)
    return () => clearTimeout(t)
  }, [pending, input])

  // guided answer button clicked
  const pickChoice = (c: NonNullable<Message['choices']>, it: NonNullable<Message['choices']>['items'][number]) => {
    if (busy) return
    if (it.needsText) {
      setPending({ slotId: c.slotId, subId: it.id, label: it.label, slotLabel: c.slotLabel, suggest: it.suggest, period: c.period })
      setMessages(prev => [...prev, { id: uid(), role: 'user', text: `${c.slotLabel} › ${it.label}` },
        { id: uid(), role: 'bot', text: it.ask || `Type the ${it.label} to search` }])
      setTimeout(() => inputRef.current?.focus(), 50)
      return
    }
    send(c.slotLabel, c.slotId, { subId: it.id, show: `${c.slotLabel} › ${it.label}${c.period ? ` (${c.period.label})` : ''}`, period: c.period })
  }

  // 🔔 alerts: queries marked "Show in alert badge" — their row count today (server), refreshed on open and every 10 min
  const [alerts, setAlerts] = useState<Array<{ slotId: string; subId: string; label: string; count: number; level?: string }>>([])
  const loadAlerts = () => {
    if (!app) return
    apiInstance.post(`/api/chatbot/${app}/alerts`, { params: { ...appVars, username: currentUser ?? '' } })
      .then(r => setAlerts(Array.isArray(r.data?.alerts) ? r.data.alerts : [])).catch(() => {})
  }
  useEffect(() => {
    loadAlerts()
    const t = setInterval(loadAlerts, 10 * 60 * 1000)
    return () => clearInterval(t)
  }, [app, currentUser, appVars?.login_company, appVars?.login_branch])
  useEffect(() => { if (open) loadAlerts() }, [open])
  const openAlert = (a: { slotId: string; subId: string; label: string }, icon = '🔔') => {
    const slot = config?.slots.find(s => s.id === a.slotId)
    send(slot?.label || a.label, a.slotId, { subId: a.subId, show: `${icon} ${a.label}` })
  }

  // 🎤 voice input (browser speech recognition — Chrome / Edge); the spoken words go into the box
  const SR: any = typeof window !== 'undefined' ? ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition) : null
  const [listening, setListening] = useState(false)
  const recRef = useRef<any>(null)
  // latest send() for the speech callbacks (they live longer than one render)
  const sendRef = useRef<(text: string) => void>(() => {})
  // 🔊 read aloud: the answer to a spoken question (on by default, the header button turns it off — kept per browser)
  const canSpeak = !!SR && typeof window !== 'undefined' && 'speechSynthesis' in window
  const [ttsOn, setTtsOn] = useState<boolean>(() => { try { return localStorage.getItem('cb_tts') !== '0' } catch { return true } })
  // 🎤 language: English or தமிழ் (spoken Tamil is turned into the chatbot's English words) — kept per browser
  const [voiceLang, setVoiceLang] = useState<'en' | 'ta'>(() => { try { return localStorage.getItem('cb_voice_lang') === 'ta' ? 'ta' : 'en' } catch { return 'en' } })
  const taUnkRef = useRef<string[]>([])      // Tamil words of the last spoken question that no list knew
  const speakNextRef = useRef(false)          // set when a spoken question is sent; the next bot answer is read
  const spokenIdRef = useRef<string | null>(null)
  // read aloud — in Tamil words when the 🎤 is தமிழ் and the computer has a Tamil voice, else Indian English
  const speakOut = (text: string) => {
    if (!canSpeak || !text) return
    const synth = window.speechSynthesis
    const taVoice = voiceLang === 'ta' ? synth.getVoices().find(v => /^ta/i.test(v.lang)) : undefined
    let say = text
    if (taVoice) say = say.replace(/\b(\d+) rows?\b/g, '$1 வரிசைகள்').replace(/\bTotal\b/g, 'மொத்தம்').replace(/\bamount\b/gi, 'தொகை')
      .replace(/^Opening\b/, 'திறக்கிறேன்').replace(/^Printing\b/, 'அச்சிடுகிறேன்').replace(/\brecords match\b/, 'பதிவுகள் உள்ளன').replace(/^No record found\b/, 'பதிவு இல்லை')
    const u = new SpeechSynthesisUtterance(say.slice(0, 600))
    if (taVoice) { u.voice = taVoice; u.lang = taVoice.lang } else u.lang = 'en-IN'
    synth.cancel(); synth.speak(u)
  }
  useEffect(() => {
    if (!speakNextRef.current || !canSpeak) return
    const last = messages[messages.length - 1]
    if (!last || last.role !== 'bot' || last.loading || last.id === spokenIdRef.current) return
    speakNextRef.current = false; spokenIdRef.current = last.id
    if (!ttsOn) return
    if (last.speak) { speakOut(last.speak); return }
    let say = String(last.text || '').replace(/[*_`#>]+/g, '').replace(/[↗›•·]/g, ' ')
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/\s+/g, ' ').trim()
    // a table: its row count + the amount columns' totals (one row: its amounts) — "41 rows. Total Debit 12,50,000, Credit 12,50,000."
    const rows = (last.rows || []).filter(r => !/^\s*(grand\s+)?total\b/i.test(String(Object.values(r ?? {})[0] ?? '')))
    const n = rows.length
    if (n && say.length < 200) {
      const hdrs = last.headers?.length ? last.headers : Object.keys(rows[0] || {})
      const nc = numColsOf(rows, hdrs)
      const amtCols = hdrs.filter((h, ci) => ci > 0 && nc.has(h) && !/day|no\b|no\.|code|id\b|rate|%|age|year|qty|count|nos/i.test(h))
      const pick = [...amtCols.filter(h => /amount|amt|total|value|balance|bal\b|debit|credit|due|net|payable|receivable|outstanding|paid/i.test(h)),
        ...amtCols].filter((h, i, a) => a.indexOf(h) === i).slice(0, 2)
      const toN = (v: any) => Number(String(v ?? '').replace(/,/g, '')) || 0
      const fmt = (x: number) => x.toLocaleString('en-IN', { maximumFractionDigits: 2 })
      const sums = pick.map(h => `${h.replace(/_/g, ' ')} ${fmt(rows.reduce((s, r) => s + toN(r[h]), 0))}`)
      say += `${say ? '. ' : ''}${n} ${n === 1 ? 'row' : 'rows'}${sums.length ? `. ${n > 1 ? 'Total ' : ''}${sums.join(', ')}` : ''}.`
    }
    if (last.pageChoices?.length && !say) say = `${last.pageChoices.length} choices.`
    speakOut(say)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages])
  // 🔔 alerts read once per login when the chatbot is opened with 🔊 on — "Alerts: Receivable overdue 4, …"
  useEffect(() => {
    if (!open || !ttsOn || !canSpeak || !alerts.length) return
    try { if (sessionStorage.getItem('cb_alerts_spoken')) return; sessionStorage.setItem('cb_alerts_spoken', '1') } catch { return }
    speakOut(`${voiceLang === 'ta' ? 'அறிவிப்புகள்' : 'Alerts'}: ${alerts.map(a => `${a.label} ${a.count}`).join(', ')}.`)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, alerts])
  // slot of the last answer — sent as context so "party bills" right after a Payable answer stays in Payable
  const lastSlotRef = useRef<string | null>(null)
  // ↑ / ↓ question history (this panel session) and where we are in it (-1 = not browsing)
  const hist = useRef<string[]>([])
  const histIdx = useRef(-1)
  // Ctrl + / anywhere in css-app → open the chatbot with the cursor in its box
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === '/') {
        e.preventDefault()
        if (!open) onOpen()
        setTimeout(() => inputRef.current?.focus(), 150)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onOpen])
  // the words the chatbot knows (slot + sub-query keywords and labels) — to pick the best speech alternative
  // + the chatbot's own command / period words, so "compare" beats "compact" and "open report" beats "a pen report"
  const CMD_WORDS = ['compare', 'versus', 'last', 'previous', 'month', 'year', 'financial', 'open', 'report', 'today', 'yesterday', 'week', 'as on', 'from', 'load', 'latest', 'new', 'slash', 'print', 'next', 'status', 'details', 'summary', 'download', 'excel', 'pdf']
  const knownWords = () => [...CMD_WORDS, ...(config?.slots || []).flatMap(s => [...(s.keywords || []), s.label, s.hint || '',
    ...(s.subs || []).flatMap(x => [...(x.keywords || []), x.label || ''])])].map(w => String(w || '').toLowerCase().trim()).filter(w => w.length > 2)
  const toggleVoice = () => {
    if (!SR) return
    if (listening) { try { recRef.current?.stop() } catch { /* ignore */ } return }
    if (canSpeak) window.speechSynthesis.cancel()   // stop reading the last answer while the user speaks
    const rec = new SR()
    const ta = voiceLang === 'ta'
    rec.lang = ta ? 'ta-IN' : 'en-IN'; rec.interimResults = true; rec.maxAlternatives = 5
    let spoken = '', failed = false, spokenUnk: string[] = []
    const known = knownWords()
    // of the browser's guesses for a phrase, take the one with the most chatbot words ("payable" over "enable")
    const origOf = new Map<string, string>()     // English words → the Tamil heard (for the unknown-word list)
    const best = (res: any) => {
      // தமிழ்: each guess turned into the chatbot's English words first
      const alts: string[] = Array.from({ length: res.length || 1 }, (_, k) => String(res[k]?.transcript || '')).filter(Boolean)
        .map(a => { if (!ta) return a; const c = tamilToQuery(a, config?.tamilWords); origOf.set(c, a); return c })
      if (alts.length < 2) return alts[0] || ''
      const score = (a: string) => { const t = ` ${a.toLowerCase()} `; return known.reduce((n, w) => n + (t.includes(` ${w} `) ? w.length : 0), 0) }
      return alts.reduce((b, a) => score(a) > score(b) ? a : b, alts[0])
    }
    rec.onresult = (ev: any) => {
      const parts: string[] = Array.from(ev.results).map((r: any) => best(r))
      spokenUnk = ta ? parts.flatMap(p => tamilUnknown(origOf.get(p) || '', config?.tamilWords)) : []
      spoken = parts.join(' ').replace(/\s+/g, ' ').trim()
      setInput(spoken)
    }
    // when the user stops speaking, ask the question straight away (no Enter needed)
    rec.onend = () => {
      setListening(false)
      if (spoken && !failed) { speakNextRef.current = true; taUnkRef.current = spokenUnk; sendRef.current(spoken) }
      else setTimeout(() => inputRef.current?.focus(), 30)
    }
    // say why it stopped instead of failing silently (microphone blocked, nothing heard, offline …)
    rec.onerror = (ev: any) => {
      setListening(false); failed = true
      const why: Record<string, string> = {
        'not-allowed': 'Microphone is blocked — allow microphone access for this site in the browser (🔒 in the address bar), then try 🎤 again.',
        'service-not-allowed': 'Voice input is not allowed in this browser / window.',
        'audio-capture': 'No microphone found — connect one and try again.',
        'no-speech': 'I did not hear anything — click 🎤 and speak again.',
        'network': 'Voice input needs an internet connection (the browser sends the audio to its speech service).',
      }
      const msg = why[ev?.error]
      if (msg) setMessages(prev => [...prev, { id: uid(), role: 'bot', text: `🎤 ${msg}`, error: ev?.error !== 'no-speech' }])
    }
    recRef.current = rec
    try { rec.start(); setListening(true) } catch { setListening(false) }
  }

  // ⭐ favourites / recent questions — per app and user, in this browser (localStorage; may be unavailable)
  type Saved = { key: string; show: string; q: string; slotId?: string; subId?: string; period?: Period }
  const lsKey = (k: string) => `cb_${k}_${app}_${currentUser || ''}`
  const lsGet = (k: string): Saved[] => { try { const v = JSON.parse(localStorage.getItem(lsKey(k)) || '[]'); return Array.isArray(v) ? v : [] } catch { return [] } }
  const lsSet = (k: string, v: Saved[]) => { try { localStorage.setItem(lsKey(k), JSON.stringify(v)) } catch { /* storage blocked */ } }
  const [recents, setRecents] = useState<Saved[]>([])
  const [favs, setFavs] = useState<Saved[]>([])
  useEffect(() => { setRecents(lsGet('recent')); setFavs(lsGet('fav')) }, [app, currentUser])
  const remember = (e: Saved) => setRecents(prev => { const n = [e, ...prev.filter(x => x.key !== e.key)].slice(0, 6); lsSet('recent', n); return n })
  const toggleFav = (e: Saved) => setFavs(prev => {
    const n = prev.some(x => x.key === e.key) ? prev.filter(x => x.key !== e.key) : [e, ...prev].slice(0, 8)
    lsSet('fav', n); return n
  })
  const rerun = (e: Saved) => send(e.q, e.slotId, { subId: e.subId, show: e.show, period: e.period })

  // 📅 date picker: a period that goes with every question until cleared
  const [dateSel, setDateSel] = useState<Period | null>(null)
  const [dateOpen, setDateOpen] = useState(false)
  const [dMode, setDMode] = useState<'ason' | 'range'>('ason')
  const [dFrom, setDFrom] = useState('')
  const [dTo, setDTo] = useState('')
  const isoD = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const dmyD = (s: string) => s ? `${s.slice(8, 10)}-${s.slice(5, 7)}-${s.slice(0, 4)}` : ''
  const mkPeriod = (from: string, to: string): Period => ({ from, to,
    label: from && to ? (from === to ? `on ${dmyD(to)}` : `${dmyD(from)} to ${dmyD(to)}`) : `as on ${dmyD(to)}` })
  const openDates = () => {
    const today = isoD(new Date())
    setDMode(dateSel?.from ? 'range' : 'ason')
    setDTo(dateSel?.to || today); setDFrom(dateSel?.from || today.slice(0, 8) + '01')
    setDateOpen(o => !o)
  }
  const applyDates = (p: Period | null) => { setDateSel(p); setDateOpen(false); setTimeout(() => inputRef.current?.focus(), 30) }
  const quick = (k: 'today' | 'thismonth' | 'lastmonth' | 'fy') => {
    const n = new Date(), y = n.getFullYear(), m = n.getMonth()
    if (k === 'today') return applyDates(mkPeriod('', isoD(n)))
    if (k === 'thismonth') return applyDates(mkPeriod(isoD(new Date(y, m, 1)), isoD(n)))
    if (k === 'lastmonth') return applyDates(mkPeriod(isoD(new Date(y, m - 1, 1)), isoD(new Date(y, m, 0))))
    const fy = m < 3 ? y - 1 : y   // April – March
    applyDates(mkPeriod(`${fy}-04-01`, isoD(n)))
  }

  // row click → the configured drill-down query with that row's value (e.g. Party Wise → Party Bills of that party)
  const drillRow = (msg: Message, row: any) => {
    const dr = msg.drill
    if (!dr || busy) return
    const val = String(row?.[dr.column] ?? '').trim()
    if (!val) return
    send(val, dr.slotId, { subId: dr.to, show: `${dr.label} › ${val}${msg.period ? ` (${msg.period.label})` : ''}`, period: msg.period })
  }

  // ── "open …" commands (typed or spoken) ─────────────────────────────────────
  // "open report" / "open it" → the last answer's report with its filters;
  // "open <report name> [value]" → that menu report (only pages in this user's menu), the value filling its party /
  // ledger parameter and the 📅 period its dates, using the Report parameters of a slot that links to it.
  const lastLinkRef = useRef<Message['link'] | null>(null)
  const normW = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9&\s]/g, ' ').replace(/\s+/g, ' ').trim()
  const paramsFor = (page: string, value: string): Record<string, any> | undefined => {
    // a slot / sub query of this chatbot that links to the page tells which report parameters to fill
    const lk = (config?.slots || []).flatMap(s => [s as any, ...(s.subs || [])]).find((x: any) => x?.linkPage === page && x.linkParams)
    if (!lk) return undefined
    const out: Record<string, any> = {}
    for (const [k, tpl] of Object.entries(lk.linkParams as Record<string, string>)) {
      const v = String(tpl).replace(/\{([^}|]+)(?:\|([^}]*))?\}/g, (_m: string, key: string, fb?: string) => {
        const t = key.trim()
        const got = t === 'to' ? (dateSel?.to || '') : t === 'from' ? (dateSel?.from || '') : (t === 'rest' || t.startsWith('col:')) ? value : ''
        return got || (fb !== undefined && fb !== 'rest' ? fb : '')
      })
      if (v !== '') out[k] = v
    }
    return Object.keys(out).length ? out : undefined
  }
  const openCommand = (q: string): boolean => {
    const t = normW(q)
    const m = /^(?:please\s+)?(?:open|go to|goto|show report|open the)\s*(.*)$/.exec(t)
    if (!m) return false
    const what = m[1].replace(/^the\s+/, '').trim()
    const say = (text: string, extra: Partial<Message> = {}) =>
      setMessages(prev => [...prev, { id: uid(), role: 'user', text: q }, { id: uid(), role: 'bot', text, ...extra }])
    if (!onOpenPage) { say('Opening pages is not available here.', { error: true }); return true }
    // "open" / "open report" / "open it" → last answer's report
    if (!what || /^(it|that|this|report|the report|this report|that report|last report)$/.test(what)) {
      // the last thing was a record ("load APAY/5" … "open it") → that record
      if (lastKindRef.current === 'record' && lastRecRef.current) {
        const lr = lastRecRef.current
        say(`Opening ${lr.label || 'it'} in ${captionOf(lr.screen)}…`)
        openRecord(lr.screen, lr.recid)
        return true
      }
      const lk = lastLinkRef.current
      if (!lk) { say('Ask a question first — then "open report" opens its report.', { error: true }); return true }
      say(`Opening ${lk.label.replace(/^Open\s+/i, '')}…`)
      onOpenPage(lk.type, lk.page, lk.params)
      if (window.innerWidth < 768) onClose()
      return true
    }
    // "open <name> [value]": best caption match among the user's menu pages
    const words = what.split(' ')
    const scored = pages.map(p => {
      const cw = normW(p.caption).split(' ').filter(w => w && w !== '-')
      const hit = cw.filter(w => words.includes(w)).length
      const full = hit === cw.length
      return { p, cw, hit, score: (full ? 100 : 0) + hit * 10 - (cw.length - hit) }
    }).filter(x => x.hit > 0 && (x.hit === x.cw.length || x.hit >= 2 || words.length === 1))   // one word ("open profit") may match part of a name
    if (!scored.length) { say(`No report or screen called "${what}" in your menu.`, { error: true }); return true }
    const top = Math.max(...scored.map(x => x.score))
    const best = scored.filter(x => x.score === top)
    const valueOf = (x: typeof scored[number]) =>
      x.p.type === 'page' ? ''   // a dashboard / cView / composite page takes no value
        : words.filter(w => !x.cw.includes(w) && !['report', 'page', 'screen', 'dashboard', 'view', 'for', 'of', 'with'].includes(w)).join(' ')
    if (best.length > 1) {
      say(`Which one should I open?`, { pageChoices: best.slice(0, 8).map(x => ({ ...x.p, params: paramsFor(x.p.page, valueOf(x)) })) })
      return true
    }
    const pick = best[0], value = valueOf(pick)
    say(`Opening ${pick.p.caption}${value ? ` for ${value}` : ''}…`)
    // a spoken / typed name ("cash") → the exact ledger / party name ("Cash") the report needs, via the name list of
    // a sub query that asks for it (its Suggestion SQL); kept as typed when nothing matches
    void (async () => {
      const exact = value ? await exactName(pick.p.page, value) : ''
      onOpenPage(pick.p.type, pick.p.page, paramsFor(pick.p.page, exact || value))
      if (window.innerWidth < 768) onClose()
    })()
    return true
  }
  const exactName = async (page: string, value: string): Promise<string> => {
    const slots = config?.slots || []
    const cands: Array<{ slotId: string; subId: string }> = []
    for (const s of slots) for (const x of s.subs || []) {
      const links = (x as any).linkPage === page || (!(x as any).linkPage && (s as any).linkPage === page)
      if (links && ((x as any).fallback || (x as any).needsText)) cands.push({ slotId: s.id, subId: x.id })
    }
    for (const c of cands) {
      try {
        const r = await apiInstance.post(`/api/chatbot/${app}/suggest`, { ...c, text: value, params: { ...appVars, username: currentUser ?? '' } })
        const items: Array<{ value: string }> = r.data?.items || []
        const v = value.toLowerCase()
        const hit = items.find(i => i.value.toLowerCase() === v) || items.find(i => i.value.toLowerCase().startsWith(v)) || items[0]
        if (hit?.value) return hit.value
      } catch { /* try the next one */ }
    }
    return ''
  }

  // ── records: find a voucher with the bot's Record lookup SQL and open it in its screen
  const captionOf = (p: string) => pages.find(x => x.page === p)?.caption || p
  // the longest menu screen caption inside the text ("Expense Journal record PRO/3" → expjo) + the text without it
  const screenIn = (text: string) => {
    const lw = ` ${text.toLowerCase().replace(/\s+/g, ' ').trim()} `
    const named = pages.filter(p => p.type === 'screen' && p.caption && lw.includes(` ${p.caption.toLowerCase()} `))
      .sort((a, b) => b.caption.length - a.caption.length)[0]
    return { named, rest: named ? lw.replace(` ${named.caption.toLowerCase()} `, ' ').trim() : text.trim() }
  }
  // the record last opened / asked about — for "print it", "open that", "status of it", "next", "previous"
  const lastRecRef = useRef<{ screen: string; recid: string; label: string } | null>(null)
  const lastKindRef = useRef<'record' | 'report' | null>(null)     // which one "open it" means
  const PRONOUN = /^(?:it|that|this|that one|this one|same|the same|same one)$/i
  // print: the screen's toolbar prints the record once it is loaded (FormToolbar reads window.__cssPrintNext)
  const openRecord = (screen: string, recid: string, print?: boolean, label?: string) => {
    lastRecRef.current = { screen, recid, label: label || lastRecRef.current?.label || '' }; lastKindRef.current = 'record'
    if (print) (window as any).__cssPrintNext = { screen, recid, at: Date.now() }
    onOpenPage?.('screen', screen, { _recid: recid }, 'load')
    if (window.innerWidth < 768) onClose()
  }
  type LookOpt = { print?: boolean; info?: boolean; nav?: 'next' | 'prev'; navid?: string }
  type LookRow = { screen: string; recid: string; label: string; info?: Record<string, any> }
  // a record's details as a Field / Value table (one) or a table of records (several)
  const showInfo = (rows: LookRow[]) => {
    const say = (t: string, extra: Partial<Message> = {}) => setMessages(prev => [...prev, { id: uid(), role: 'bot', text: t, ...extra }])
    const val = (v: any) => v == null ? '' : String(v).trim()
    if (rows.length === 1) {
      const one = rows[0], inf = one.info || {}
      lastRecRef.current = { screen: one.screen, recid: one.recid, label: one.label }; lastKindRef.current = 'record'
      const kv = Object.entries(inf).filter(([, v]) => val(v) !== '').map(([k, v]) => ({ Field: k, Value: val(v) }))
      const g = (k: string) => val(Object.entries(inf).find(([n]) => n.toLowerCase() === k)?.[1])
      const speak = [g('voucher'), g('type'), g('party'), g('amount') && `amount ${g('amount')}`, g('status')].filter(Boolean).join(', ')
      say(kv.length ? `${captionOf(one.screen)} — ${one.label}` : one.label, {
        rows: kv.length ? kv : undefined, headers: kv.length ? ['Field', 'Value'] : undefined, speak: speak || undefined,
        pageChoices: [{ page: one.screen, caption: `Open in ${captionOf(one.screen)}`, type: 'screen', params: { _recid: one.recid }, lcate: 'load' }] })
      return
    }
    const keys = [...new Set(rows.flatMap(x => Object.keys(x.info || {})))]
    if (!keys.length) { say(`${rows.length} records match.`, { pageChoices: rows.map(x => ({ page: x.screen, caption: `${x.label}  (${captionOf(x.screen)})`, type: 'screen' as const, params: { _recid: x.recid }, lcate: 'load' as const })) }); return }
    say(`${rows.length} records match.`, { rows: rows.map(x => Object.fromEntries(keys.map(k => [k, val(x.info?.[k])]))), headers: keys })
  }
  // one match → open (or print / show) it; several → choices; last = the newest match; nav = next / previous of navid
  const lookupRecord = async (text: string, screen: string, last: boolean, shown: string, opt: LookOpt = {}) => {
    const say = (t: string, extra: Partial<Message> = {}) => setMessages(prev => [...prev, { id: uid(), role: 'bot', text: t, ...extra }])
    if (!onOpenPage && !opt.info) { say('Opening screens is not available here.', { error: true }); return }
    try {
      const r = await apiInstance.post(`/api/chatbot/${app}/lookup`, { text, screen, last, nav: opt.nav, navid: opt.navid, params: { ...appVars, username: currentUser ?? '' } })
      if (!r.data?.status) { say(r.data?.message || 'Could not look that up.', { error: true }); return }
      const rows: LookRow[] = r.data.rows || []
      if (!rows.length) {
        say(opt.nav ? `No ${opt.nav === 'next' ? 'next' : 'previous'} ${captionOf(screen)} entry.` : `No record found for "${shown}".`, { error: true }); return
      }
      if (opt.info) { showInfo(rows); return }
      if (rows.length > 1) {
        say(`${rows.length} records match — which one${opt.print ? ' to print' : ''}?`, { pageChoices: rows.map(x => ({ page: x.screen, caption: `${x.label}  (${captionOf(x.screen)})`, type: 'screen' as const, params: { _recid: x.recid }, lcate: 'load' as const, print: opt.print })) })
        return
      }
      const one = rows[0]
      say(`${opt.print ? 'Printing' : 'Opening'} ${one.label} in ${captionOf(one.screen)}…`)
      openRecord(one.screen, one.recid, opt.print, one.label)
    } catch (e: any) { say(e?.response?.data?.message || 'Could not look that up.', { error: true }) }
  }
  // "load APAY/5", "load advance payment 5", "load a pay slash 5" (voice), "load last expense journal", "load vetri last bill",
  // "load advance payment yesterday", "load payment 25000", "open voucher 26-27/APAY/5", "print APAY/5", "print it"
  const loadCommand = (q: string): boolean => {
    const t = q.trim()
    const pm = /^(?:please\s+)?print\s+(?:the\s+)?(.+)$/i.exec(t)
    const m = pm || /^(?:please\s+)?(?:load|lode|loads|open\s+(?:voucher|record|entry)|show\s+(?:voucher|record|entry))\s+(.+)$/i.exec(t)
      || /^(?:please\s+)?(?:open|show)\s+(?:the\s+|my\s+)?((?:last|latest)\s+.+)$/i.exec(t)
    if (!m) return false
    const print = !!pm
    const what = m[1].trim()
    setMessages(prev => [...prev, { id: uid(), role: 'user', text: q }])
    const say = (text: string, extra: Partial<Message> = {}) => setMessages(prev => [...prev, { id: uid(), role: 'bot', text, ...extra }])
    // "print it" / "load that": the record last opened or asked about
    if (PRONOUN.test(what)) {
      const lr = lastRecRef.current
      if (!lr) { say('Which record? Load or ask about one first, e.g. "load APAY/5".'); return true }
      say(`${print ? 'Printing' : 'Opening'} ${lr.label || 'it'} in ${captionOf(lr.screen)}…`)
      openRecord(lr.screen, lr.recid, print)
      return true
    }
    // "last" / "latest" anywhere = the newest match ("last month" / "last week" / "last year" are periods)
    const lastRe = /\b(?:the\s+)?(?:last|latest|recent)\b(?!\s+(?:month|week|year|fy|financial|fin)\b)/i
    const last = lastRe.test(what)
    const plain = what.replace(lastRe, ' ').replace(/\s+/g, ' ').trim()
    const { named, rest } = screenIn(plain)
    const restText = rest.replace(/^(?:one|entry|record|voucher|bill)$/i, '').trim()
    if (!config?.recordLookup) { say('Loading records is not set up for this application.', { error: true }); return true }
    if (!named && !restText) { say(`Which record? e.g. "load last ${pages.find(p => p.type === 'screen')?.caption || 'Advance Payment'}" or "load APAY/5".`); return true }
    if (named && !restText && !last) { say(`Which ${named.caption} record? e.g. "load ${named.caption} 5", "load last ${named.caption}" or "load ${named.caption} yesterday".`); return true }
    void lookupRecord(named ? restText : plain, named?.page || '', last, what, { print })
    return true
  }
  // "next" / "previous" (one / voucher / entry): the record after / before the last one, in the same screen
  const navCommand = (q: string): boolean => {
    const m = /^(?:please\s+)?(?:(?:open|load|show|go\s+to)\s+)?(?:the\s+)?(next|previous|prev|before|after)(?:\s+(?:one|voucher|record|entry|bill))?$/i.exec(q.trim())
    if (!m) return false
    const lr = lastRecRef.current
    if (!lr || !config?.recordLookup) return false          // nothing to step from — let the question go to the server
    const nav = /^(next|after)$/i.test(m[1]) ? 'next' as const : 'prev' as const
    setMessages(prev => [...prev, { id: uid(), role: 'user', text: q }])
    void lookupRecord('', lr.screen, true, q, { nav, navid: lr.recid })
    return true
  }
  // "status of APAY/5", "details of it", "who approved PUR/2": the record's details (columns of the Record lookup SQL) — no screen opened
  const infoCommand = (q: string): boolean => {
    const t = q.trim()
    const m = /^(?:please\s+)?(?:show\s+(?:me\s+)?|what(?:'s|\s+is)\s+(?:the\s+)?|tell\s+me\s+(?:the\s+)?)?(?:status|details?|info|information|summary|amount|balance)\s+(?:of\s+|for\s+|about\s+)?(.+)$/i.exec(t)
      || /^(?:please\s+)?who\s+(?:approved|created|entered|made|updated|changed)\s+(.+)$/i.exec(t)
    if (!m || !config?.recordLookup) return false
    const what = m[1].replace(/^(?:the\s+)?(?:voucher|record|entry|bill)\s+/i, '').trim()
    if (!PRONOUN.test(what) && !/\d/.test(what)) return false   // "details of party" etc. is a question for the server
    setMessages(prev => [...prev, { id: uid(), role: 'user', text: q }])
    if (PRONOUN.test(what)) {
      const lr = lastRecRef.current
      if (!lr) { setMessages(prev => [...prev, { id: uid(), role: 'bot', text: 'Which record? e.g. "status of APAY/5".' }]); return true }
      void lookupRecord(lr.label.split('·')[0].trim() || '', lr.screen, false, lr.label, { info: true })
      return true
    }
    const { named, rest } = screenIn(what)
    void lookupRecord(named ? rest : what, named?.page || '', false, what, { info: true })
    return true
  }
  // 📋 "today summary" / "daily summary" / "good morning" (இன்றைய சுருக்கம்): every query marked "Show in daily summary" —
  // one line each (row count + amount totals, ▲ / ▼ against yesterday), chips to open each, read aloud when 🔊 is on.
  // It also comes up on its own the first time the chatbot is opened each day.
  const summaryCommand = (q: string): boolean => {
    if (!/^(?:please\s+)?(?:show\s+(?:me\s+)?|give\s+(?:me\s+)?)?(?:(?:the\s+)?(?:today'?s?|daily|day'?s?|morning)\s+(?:summary|briefing|brief|update)|summary\s+(?:of\s+|for\s+)?today|today\s+summary|briefing|good\s+morning)$/i.test(q.trim())) return false
    runSummary(q)
    return true
  }
  // q = the user's words; null = the automatic first-open-of-the-day summary (no question bubble)
  const runSummary = (q: string | null) => {
    const lid = uid()
    setMessages(prev => [...prev, ...(q ? [{ id: uid(), role: 'user' as const, text: q }] : []), { id: lid, role: 'bot', loading: true }])
    if (ttsOn && canSpeak) speakNextRef.current = true          // a briefing is read out even when typed
    const done = (m: Partial<Message>) => setMessages(prev => prev.map(x => x.id === lid ? { id: lid, role: 'bot', ...m } : x))
    const fmt = (x: number) => x.toLocaleString('en-IN', { maximumFractionDigits: 2 })
    apiInstance.post(`/api/chatbot/${app}/summary`, { params: { ...appVars, username: currentUser ?? '' }, compare: true }).then(r => {
      const items: Array<{ slotId: string; subId: string; label: string; count: number; totals?: Record<string, number>; error?: string
        prevCount?: number; prevTotals?: Record<string, number> }> = Array.isArray(r.data?.items) ? r.data.items : []
      if (!r.data?.status) { done({ text: r.data?.message || 'Could not get the summary.', error: true }); return }
      if (!items.length) { done({ text: 'No daily summary is set up yet — in css-admin → Chatbot, turn on "Show in daily summary" for the queries to include.' }); return }
      const tot = (it: typeof items[number]) => Object.entries(it.totals || {}).map(([k, v]) => `${k.replace(/_/g, ' ')} ${fmt(v)}`).join(' · ')
      const day = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
      // ▲ / ▼ against yesterday: the row count, then each amount total ("▲2 · Balance ▼5,000"); same = "same"
      const hasPrev = items.some(it => it.prevCount !== undefined)
      const delta = (cur: number, prev?: number) => {
        if (prev === undefined || prev === null) return null
        const d = Math.round((cur - Number(prev)) * 100) / 100
        return d
      }
      const change = (it: typeof items[number], spoken = false) => {
        if (it.error || it.prevCount === undefined) return ''
        const parts: string[] = []
        const dc = delta(it.count, it.prevCount)
        if (dc) parts.push(spoken ? `${dc > 0 ? 'up' : 'down'} ${fmt(Math.abs(dc))}` : `${dc > 0 ? '▲' : '▼'}${fmt(Math.abs(dc))}`)
        for (const [k, v] of Object.entries(it.totals || {})) {
          const dv = delta(v, it.prevTotals?.[k] ?? 0)
          if (dv) parts.push(spoken ? `${k.replace(/_/g, ' ')} ${dv > 0 ? 'up' : 'down'} ${fmt(Math.abs(dv))}` : `${k.replace(/_/g, ' ')} ${dv > 0 ? '▲' : '▼'}${fmt(Math.abs(dv))}`)
        }
        return parts.length ? parts.join(spoken ? ', ' : ' · ') : (spoken ? '' : 'same')
      }
      done({
        text: `📋 ${q ? '' : 'Good day! '}Summary for ${day}`,
        rows: items.map(it => ({ Item: it.label, Count: it.error ? '—' : it.count, Totals: it.error ? 'error' : tot(it), ...(hasPrev ? { 'vs Yesterday': change(it) } : {}) })),
        headers: ['Item', 'Count', 'Totals', ...(hasPrev ? ['vs Yesterday'] : [])], slotLabel: 'Daily Summary',
        summaryChips: items.filter(it => !it.error && it.count > 0).map(({ slotId, subId, label, count }) => ({ slotId, subId, label, count })),
        speak: `Summary for today. ${items.filter(it => !it.error).map(it => {
          const ch = change(it, true)
          return `${it.label} ${it.count}${tot(it) ? `, ${tot(it).replace(/ · /g, ', ')}` : ''}${ch ? `, ${ch} from yesterday` : ''}`
        }).join('. ')}.`,
      })
    }).catch((e: any) => done({ text: e?.response?.data?.message || 'Could not get the summary.', error: true }))
  }
  // 📋 the daily summary on its own, the first time the chatbot is opened each day (per user, in this browser)
  useEffect(() => {
    if (!open || !config?.enabled) return
    if (!(config.slots || []).some(s => [s, ...(s.subs || [])].some((x: any) => x?.summary?.enabled))) return
    const day = isoD(new Date())
    try {
      if (localStorage.getItem(lsKey('summary_day')) === day) return
      localStorage.setItem(lsKey('summary_day'), day)
    } catch { return }
    runSummary(null)
  }, [open, config])
  // ⬇ "download it" / "send to excel" / "export pdf" / "excel": the last answer table as a file
  const exportCommand = (q: string): boolean => {
    const m = /^(?:please\s+)?(?:(?:download|export|send|save)(?:\s+(?:it|this|that|them|the\s+(?:table|result|answer|data|rows)))?(?:\s+(?:to|as|in|into))?(?:\s+(?:an?\s+)?(excel|xlsx|pdf))?|(excel|pdf))(?:\s+(?:file|sheet))?$/i.exec(q.trim())
    if (!m) return false
    const kind = /pdf/i.test(m[1] || m[2] || '') ? 'pdf' as const : 'xlsx' as const
    const last = [...messages].reverse().find(x => x.role === 'bot' && x.rows?.length)
    setMessages(prev => [...prev, { id: uid(), role: 'user', text: q },
      { id: uid(), role: 'bot', text: last ? `Downloading ${last.slotLabel || 'the table'} as ${kind === 'pdf' ? 'PDF' : 'Excel'}…` : 'There is no table to download yet — ask a question first.', error: !last }])
    if (last) void downloadAoa(rowsAoa(last.rows || [], last.headers), last.slotLabel || 'Chatbot', kind)
    return true
  }
  // "new advance payment" / "add expense journal entry": that screen, ready for a new entry (an exact screen name).
  // Words after the name fill the entry: "new advance payment kaveri 25000 for diesel", "make expense journal Purchase
  // Voucher type for Kaveri party Bank Charges 1000". The first number is the amount ("rs 2 lakh", "25k" too);
  // "towards / being / narration / remarks …" starts the narration; the other words go to the screen as text, which
  // matches them to its dropdowns' options (form/service/voicePrefill.ts) and says what it filled.
  const newCommand = (q: string): boolean => {
    const m = /^(?:please\s+)?(?:add new|create new|new|add|create|make)\s+(?:an?\s+)?(.+?)(?:\s+(?:entry|voucher|screen|form|record))?$/i.exec(q.trim())
    if (!m || !onOpenPage) return false
    const want = normW(m[1])
    let pick = pages.find(p => p.type === 'screen' && normW(p.caption) === want)
    let rest = ''
    if (!pick) {
      // the longest screen name the words start with; what follows is the values
      const cands = pages.filter(p => p.type === 'screen' && normW(p.caption) && want.startsWith(normW(p.caption) + ' '))
        .sort((x, y) => normW(y.caption).length - normW(x.caption).length)
      pick = cands[0]
      if (!pick) return false
      const capWords = normW(pick.caption).split(' ').length
      rest = m[1].trim().split(/\s+/).slice(capWords).join(' ').replace(/^(?:entry|voucher|record)\s+/i, '')
    }
    const pf: { text?: string; amount?: number; narration?: string } = {}
    if (rest) {
      let r = ` ${rest} `
      const nm = /\s(?:towards|being|narration|remarks?|note)\s+(.+?)\s*$/i.exec(r)
      if (nm) { pf.narration = nm[1].trim(); r = r.slice(0, nm.index) + ' ' }
      const am = /\s(?:rs\.?\s*|₹\s*)?(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|l|lakh|lakhs|lac|lacs|cr|crore|crores)?(?:\s*(?:rupees|rs))?(?=\s)/i.exec(r)
      if (am) {
        const u = (am[2] || '').toLowerCase()
        pf.amount = Number(am[1].replace(/,/g, '')) * (/^(k|thousand)$/.test(u) ? 1e3 : /^(l|lakhs?|lacs?)$/.test(u) ? 1e5 : /^(cr|crores?)$/.test(u) ? 1e7 : 1)
        r = r.slice(0, am.index) + ' ' + r.slice(am.index + am[0].length)
      }
      const text = r.replace(/\s+/g, ' ').trim()
      if (text) pf.text = text
    }
    const has = Object.keys(pf).length > 0
    const what = [pf.text && `"${pf.text}"`, pf.amount !== undefined && `amount ${pf.amount.toLocaleString('en-IN')}`, pf.narration && `narration "${pf.narration}"`].filter(Boolean).join(', ')
    setMessages(prev => [...prev, { id: uid(), role: 'user', text: q }, { id: uid(), role: 'bot', text: `Opening a new ${pick!.caption} entry${has ? ` with ${what}` : ''}…` }])
    onOpenPage('screen', pick.page, has ? { __prefill: pf } : undefined, 'new')
    if (window.innerWidth < 768) onClose()
    return true
  }

  // 🔎 follow-up on the last answer table, in the browser (no server call): "above 1 lakh", "below 5000 by debit",
  // "top 5", "bottom 3 by balance", "sort by balance", "sort by party desc", "only kaveri", "show all" (back to every row).
  // Tamil word order works too: "1 லட்சத்துக்கு மேல்" → "1 lakh above", "காவேரி மட்டும்" → "kaveri only".
  const filterCommand = (q: string): boolean => {
    const s = q.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^(?:please |(?:show|give|list|filter)(?: me)? )/, '').replace(/^(?:the )?(?:rows?|ones|those|amounts?) /, '')
    const last = [...messages].reverse().find(x => x.role === 'bot' && x.rows?.length && !x.summaryChips && !x.loading)
    if (!last) return false
    const hdrs = last.headers?.length ? last.headers : Object.keys(last.rows![0] || {})
    const isTotal = (r: any) => /^\s*(grand\s+)?total\b/i.test(String(Object.values(r ?? {})[0] ?? ''))
    const normC = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '')
    const colOf = (name?: string) => {
      const n = normC(name || ''); if (!n) return undefined
      return hdrs.find(h => normC(h) === n) || hdrs.find(h => normC(h).includes(n)) || hdrs.find(h => normC(h).length >= 3 && n.includes(normC(h)))
    }
    const amtOf = (v: any) => isEmpty(v) ? NaN : chartNum(v)
    const unit = (u?: string) => !u ? 1 : /^(k|thousand)/.test(u) ? 1e3 : /^(l|lakh|lakhs|lac|lacs)$/.test(u) ? 1e5 : /^(cr|crore|crores)$/.test(u) ? 1e7 : 1
    const UNIT = '(k|thousand|thousands|l|lakh|lakhs|lac|lacs|cr|crore|crores)?'
    let m: RegExpExecArray | null
    let kind: 'cmp' | 'top' | 'sort' | 'only' | 'all' | '' = '', op = '', limit = 0, colName = '', desc = true, word = '', amount = 0
    if ((m = new RegExp(`^(above|over|more than|greater than|>=?|below|under|less than|<=?) (?:rs\\.? ?|₹ ?)?([\\d.,]+) ?${UNIT}(?: (?:rupees|rs))?(?: (?:in|by|on|of) (.+))?$`).exec(s))) {
      kind = 'cmp'; op = m[1]; amount = Number(m[2].replace(/,/g, '')) * unit(m[3]); colName = m[4] || ''
    } else if ((m = new RegExp(`^(?:rs\\.? ?|₹ ?)?([\\d.,]+) ?${UNIT}(?: (?:rupees|rs))? (above|over|more|below|under|less)(?: (?:in|by|on|of) (.+))?$`).exec(s))) {
      kind = 'cmp'; op = m[3]; amount = Number(m[1].replace(/,/g, '')) * unit(m[2]); colName = m[4] || ''
    } else if ((m = /^(top|bottom|highest|lowest|biggest|smallest|first|last) (\d{1,4})(?: (?:by|on|in) (.+))?$/.exec(s))) {
      kind = 'top'; limit = Number(m[2]); colName = m[3] || ''; desc = !/bottom|lowest|smallest/.test(m[1])
      if (/first|last/.test(m[1])) { kind = 'top'; op = m[1] }              // first / last N rows as they are
    } else if ((m = /^(?:sort|order|arrange)(?: (?:it|them|this|rows))? by (.+?)(?: (asc|ascending|desc|descending|high to low|low to high|a to z|z to a))?$/.exec(s))
      || (m = /^(.+?) (?:sort|order) by$/.exec(s))) {
      kind = 'sort'; colName = m[1]; desc = m[2] ? /desc|high to low|z to a/.test(m[2]) : true
    } else if ((m = /^only (.+)$/.exec(s)) || (m = /^(.+?) only$/.exec(s))) {
      kind = 'only'; word = m[1].trim()
    } else if (last.filterOf && /^(?:all|all rows|everything|clear(?: the)? filter|remove(?: the)? filter|reset|show all|full list)$/.test(s)) {
      kind = 'all'
    }
    if (!kind) return false
    // "show all" → the table this filter started from
    const src = kind === 'all' ? messages.find(x => x.id === last.filterOf) : undefined
    const base = (src || last).rows!.filter(r => !isTotal(r))
    const nums = [...numColsOf(base, hdrs)]
    const AMT = /amount|amt|total|value|balance|bal\b|debit|credit|due|net|payable|receivable|outstanding|paid/i
    const NOT = /day|\bno\b|no\.|code|\bid\b|recid|sno|rate|%|age|year/i
    const defNum = nums.find(h => AMT.test(h) && !NOT.test(h)) || nums.find(h => !NOT.test(h)) || nums[0]
    const reply = (text: string, rows?: any[], note?: string) => {
      setMessages(prev => [...prev, { id: uid(), role: 'user', text: q },
        rows ? { id: uid(), role: 'bot', text, rows, headers: hdrs, slotLabel: last.slotLabel, period: last.period, drill: last.drill, link: last.link,
          view: last.view, chartCfg: last.chartCfg, filterOf: src ? undefined : (last.filterOf || last.id),
          slotKeyword: src ? src.slotKeyword : [last.slotKeyword, note].filter(Boolean).join(' · ') }
          : { id: uid(), role: 'bot', text, error: true }])
    }
    if (kind === 'all') { reply(`All ${base.length} rows`, base); return true }
    if (kind === 'only') {
      const w = word.toLowerCase()
      const texts = hdrs.filter(h => !nums.includes(h))
      const rows = base.filter(r => texts.some(h => String(r[h] ?? '').toLowerCase().includes(w)))
      reply(rows.length ? `${rows.length} of ${base.length} rows with "${word}"` : `No rows with "${word}" in ${last.slotLabel || 'the last table'}.`, rows, `only "${word}"`)
      return true
    }
    if (kind === 'top' && (op === 'first' || op === 'last')) {
      const rows = op === 'first' ? base.slice(0, limit) : base.slice(-limit)
      reply(`${op === 'first' ? 'First' : 'Last'} ${rows.length} of ${base.length} rows`, rows, `${op} ${limit}`); return true
    }
    const col = colName ? colOf(colName) : defNum
    if (!col) { reply(colName ? `There is no "${colName}" column in ${last.slotLabel || 'the last table'} — columns: ${hdrs.join(', ')}.` : 'The last table has no amount column to use.'); return true }
    const isN = nums.includes(col)
    if (kind === 'cmp') {
      if (!isN) { reply(`"${col}" is not an amount column.`); return true }
      const up = /above|over|more|greater|>/.test(op), eq = /=/.test(op)
      const rows = base.filter(r => { const v = amtOf(r[col]); return !isNaN(v) && (up ? (eq ? v >= amount : v > amount) : (eq ? v <= amount : v < amount)) })
      const amtTxt = amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })
      const note = `${col.replace(/_/g, ' ')} ${up ? '>' : '<'}${eq ? '=' : ''} ${amtTxt}`
      reply(rows.length ? `${rows.length} of ${base.length} rows with ${note}` : `No rows with ${note}.`, rows, note)
      return true
    }
    const cmpRows = (a: any, b: any) => {
      if (isN) { const x = amtOf(a[col]), y = amtOf(b[col]); return (isNaN(x) ? -Infinity : x) - (isNaN(y) ? -Infinity : y) }
      return String(a[col] ?? '').localeCompare(String(b[col] ?? ''), undefined, { numeric: true, sensitivity: 'base' })
    }
    const sorted = [...base].sort((a, b) => desc ? cmpRows(b, a) : cmpRows(a, b))
    if (kind === 'top') {
      const rows = sorted.slice(0, limit)
      const note = `${desc ? 'top' : 'bottom'} ${limit} by ${col.replace(/_/g, ' ')}`
      reply(`${desc ? 'Top' : 'Bottom'} ${rows.length} of ${base.length} by ${col.replace(/_/g, ' ')}`, rows, note); return true
    }
    // sort: text columns read A → Z unless asked otherwise
    const d2 = isN ? desc : /desc|z to a|high to low/.test(s)
    const rows = d2 === desc ? sorted : [...sorted].reverse()
    const note = `sorted by ${col.replace(/_/g, ' ')} ${isN ? (d2 ? 'high → low' : 'low → high') : (d2 ? 'Z → A' : 'A → Z')}`
    reply(`${base.length} rows, ${note}`, rows, note)
    return true
  }

  const send = async (text?: string, forceSlotId?: string, opt?: { subId?: string; show?: string; period?: Period }) => {
    const q0 = (text ?? input).trim()
    // typed Tamil (not a guided option / text answer) → the chatbot's English words, like spoken Tamil
    const q = !forceSlotId && !opt && !pending && /[\u0B80-\u0BFF]/.test(q0) ? tamilToQuery(q0, config?.tamilWords) : q0
    if (!q || busy) return
    // Tamil words no list knew — typed now, or from the spoken question just sent
    const taUnknownWords = q !== q0 ? tamilUnknown(q0, config?.tamilWords) : (text !== undefined ? taUnkRef.current : [])
    taUnkRef.current = []
    // "load …" opens a record in its screen; "today summary"; "download it"
    if (!forceSlotId && !opt && !pending && (summaryCommand(q) || exportCommand(q) || filterCommand(q) || loadCommand(q) || newCommand(q) || navCommand(q) || infoCommand(q))) { setInput(''); return }
    // typed / spoken questions go into the ↑ / ↓ history (not option clicks)
    if (!forceSlotId && !opt) { hist.current = [...hist.current.filter(h => h !== q), q].slice(-30); histIdx.current = -1 }
    // a typed / spoken "open …" command opens a page instead of asking the server
    if (!forceSlotId && !opt && !pending && openCommand(q)) { setInput(''); return }
    setInput('')
    // a typed answer to a guided option that asked for text (party name / code)
    const pend = !forceSlotId ? pending : null
    if (pend) setPending(null)
    const shown = opt?.show ?? (pend ? `${pend.slotLabel} › ${pend.label}: ${q}` : q)
    // period: carried over from the earlier answer, else the one picked with the 📅 button (a date typed in the
    // question still wins — the server uses `dates` only when the text has none)
    const carry = opt?.period ?? pend?.period ?? dateSel ?? undefined
    const thinkId = uid()
    setMessages(prev => [...prev, { id: uid(), role: 'user', text: shown }, { id: thinkId, role: 'bot', loading: true }])
    setBusy(true)
    try {
      // Merge app variables (login_branch, etc.) into params so :login_branch works in SQL
      const r = await apiInstance.post(`/api/chatbot/${app}/query`, {
        keyword: q,
        slotId: pend?.slotId ?? forceSlotId ?? selectedSlot ?? undefined,
        subId: pend?.subId ?? opt?.subId ?? undefined,
        contextSlotId: lastSlotRef.current || undefined,   // follow-up like "party bills" stays in the last slot
        dates: carry ? { from: carry.from, to: carry.to } : undefined,
        params: { ...appVars, username: currentUser ?? '' },  // search/search1 computed server-side from keyword
        taUnknown: taUnknownWords.length ? taUnknownWords : undefined,
      })
      const d = r.data
      const period: Period | undefined = d.period || undefined
      let bot: Message
      if (!d.status) {
        bot = { id: thinkId, role: 'bot', text: d.message, error: true }
      } else if (d.askFor) {
        // the typed option needs a name (e.g. "ledger balance") → ask for it, like clicking that option
        const a = d.askFor
        setPending({ slotId: a.slotId, subId: a.subId, label: a.label, slotLabel: a.slotLabel, suggest: a.suggest, period: a.period || carry })
        bot = { id: thinkId, role: 'bot', text: a.ask + (a.period ? ` (${a.period.label})` : '') }
        setTimeout(() => inputRef.current?.focus(), 50)
      } else if (d.guided && Array.isArray(d.choices)) {
        bot = { id: thinkId, role: 'bot', text: d.message + (period ? ` (${period.label})` : ''),
          choices: { slotId: d.slotId, slotLabel: d.slot, items: d.choices, period } }
      } else if (!d.matched) {
        bot = { id: thinkId, role: 'bot', text: d.message }
      } else {
        // Check if slot has a message template and result is single row
        // by id (labels can repeat); older servers send only the label
        const slot = config?.slots.find(s => d.slotId ? s.id === d.slotId : s.label === d.slot)
        // a sub query answers with its own template; its link falls back to the slot's
        const sub = d.subId ? slot?.subs?.find(x => x.id === d.subId) : undefined
        const tmpl = (sub ? sub.msgTemplate : slot?.msgTemplate)?.trim()
        const lk = sub?.linkPage?.trim() ? sub : slot
        const linkPage = lk?.linkPage?.trim()
        // report parameters for "Open report": the link's linkParams with {to} {from} {rest} {col:Name} filled in
        // from this answer ("{x|ALL}" = fallback when x is empty; a param that stays empty is left out → report default)
        const fillTok = (tpl: string): string => String(tpl ?? '').replace(/\{([^}|]+)(?:\|([^}]*))?\}/g, (_m: string, k: string, fb?: string) => {
          const key = k.trim()
          let v = ''
          if (key === 'to') v = d.period?.to || ''
          else if (key === 'from') v = d.period?.from || ''
          else if (key === 'rest') v = String(d.rest ?? '').trim()
          else if (key.startsWith('col:')) {             // a column whose value is the same in every row
            const col = key.slice(4), vals: string[] = [...new Set<string>((d.rows || []).map((r: any) => String(r?.[col] ?? '').trim()).filter(Boolean))]
            v = vals.length === 1 ? vals[0] : ''
          }
          if (!v && fb !== undefined) v = fb === 'rest' ? String(d.rest ?? '').trim() : fb
          return v
        })
        const lparams: Record<string, any> = {}
        for (const [k, tpl] of Object.entries((lk as any)?.linkParams || {})) { const v = fillTok(String(tpl)); if (v !== '') lparams[k] = v }
        const link = linkPage && onOpenPage
          ? { page: linkPage, type: lk?.linkType === 'screen' ? 'screen' as const : 'report' as const,
              label: lk?.linkLabel?.trim() || (lk?.linkType === 'screen' ? 'Open screen' : 'Open report'),
              params: Object.keys(lparams).length ? lparams : undefined }
          : undefined
        const ai: Message['ai'] = d.insight && d.slotId && d.rows?.length
          ? { ask: { keyword: q, slotId: d.slotId, subId: d.subId || '__main__' }, state: 'idle' } : undefined
        if (tmpl && d.rows?.length === 1 && !d.compare) {
          // Replace {column_name} and {username} placeholders
          const row = d.rows[0]
          const msg = tmpl
            .replace(/\{username\}/gi, currentUser ?? '')
            .replace(/\{([^}]+)\}/g, (_: string, rawCol: string) => {
              const col = rawCol.trim()  // trim spaces inside { col }
              if (col.toLowerCase() === 'username') return currentUser ?? ''
              if (col.toLowerCase() === 'search') return q  // {search} = user's typed keyword
              // Case-insensitive column lookup
              const key = Object.keys(row).find(k => k.toLowerCase() === col.toLowerCase())
              return key ? String(row[key] ?? '') : ''
            })
          bot = { id: thinkId, role: 'bot', text: msg + (period ? ` (${period.label})` : ''), link, ai, period }
        } else {
          const hdr = d.rows?.length ? Object.keys(d.rows[0]) : []
          // default view from the sub query's (else the slot's) chart setting, when the result can be charted
          // a comparison answer (… vs last month) opens as a Bar chart of this period against the previous one
          const chartCfg: ChatChartCfg | undefined = d.compare && hdr.length
            ? { type: 'bar', x: hdr[0], y: ['This period', 'Previous'] }
            : (sub?.chart?.type ? sub.chart : undefined) ?? (slot?.chart?.type ? slot.chart : undefined)
          const view: ChatView = chartCfg?.type && chartCfg.type !== 'table' && chartColumns(d.rows ?? [], hdr, chartCfg) ? chartCfg.type : 'table'
          // drill-down: the sub query's (or, for the slot's own SQL, the slot's) setting, when its column is in the result
          const dcfg = sub ? sub.drill : slot?.drill
          const dslot = config?.slots.find(s => s.id === (dcfg?.slot || d.slotId))
          const drill: Message['drill'] = dcfg?.to && dcfg.column && hdr.includes(dcfg.column) && dslot
            ? { slotId: dslot.id, to: dcfg.to, column: dcfg.column,
                label: `${dslot.label} · ${dcfg.to === '__main__' ? (dslot.mainLabel || 'Summary') : (dslot.subs?.find(x => x.id === dcfg.to)?.label || '')}` }
            : undefined
          bot = { id: thinkId, role: 'bot', slotLabel: d.slot, slotKeyword: [d.keyword, period?.label].filter(Boolean).join(' · '),
            rows: d.rows ?? [], headers: hdr, link, ai, view, chartCfg, drill, period }
        }
      }
      setMessages(prev => prev.map(m => m.id === thinkId ? bot : m))
      if (bot.link) { lastLinkRef.current = bot.link; lastKindRef.current = 'report' }   // for "open report"
      // answered (or options shown) → keep it in Recent, with what is needed to ask it again exactly
      if (d.status && (d.matched || d.guided)) {
        if (d.slotId) lastSlotRef.current = d.slotId
        const sid = pend?.slotId ?? forceSlotId ?? selectedSlot ?? undefined
        const bid = pend?.subId ?? opt?.subId ?? undefined
        remember({ key: [q, sid || '', bid || '', carry?.from || '', carry?.to || ''].join('|').toLowerCase(),
          show: shown, q, slotId: sid, subId: bid, period: carry })
      }
    } catch (e: any) {
      const msg = e?.response?.status === 401 ? 'Session expired — please log in again.'
        : (e?.response?.data?.message || 'Request failed.')
      setMessages(prev => prev.map(m => m.id === thinkId
        ? { id: thinkId, role: 'bot', text: msg, error: true } : m))
    } finally { setBusy(false) }
  }
  sendRef.current = (t: string) => { void send(t) }   // voice input sends with the current state

  const panelW = 380

  // Number-like cell: a number, or text like "46,52,070.00" / "-5,600.00" / "12" (SQL to_char output) —
  // Number() rejects the commas, so formatted amounts used to be left-aligned. Dates (25-12-2026) are not numbers.
  const isNumLike = (v: any) => typeof v === 'number' || /^[-+]?(\d[\d,]*)(\.\d+)?$/.test(String(v ?? '').trim())
  const isEmpty = (v: any) => v === null || v === undefined || String(v).trim() === ''
  // a column is numeric when it has a value and every non-empty value is number-like
  const numColsOf = (rows: any[], hdrs: string[]) =>
    new Set(hdrs.filter(h => rows.some(r => !isEmpty(r[h])) && rows.every(r => isEmpty(r[h]) || isNumLike(r[h]))))

  // Detect image path — render <img> instead of text
  const renderCell = (val: any) => {
    const s = String(val ?? '')
    if (!s) return <span style={{ color:'#9ca3af' }}>—</span>
    const isImg = /\.(jpg|jpeg|png|gif|webp|svg|bmp)(\?.*)?$/i.test(s) || /^data:image\//i.test(s)
    if (isImg) {
      const baseURL = (apiInstance.defaults?.baseURL || '').replace(/\/$/, '')
      const src = s.startsWith('http') || s.startsWith('data:') ? s : baseURL + (s.startsWith('/') ? s : '/' + s)
      return <img src={src} alt="" style={{ maxHeight:72, maxWidth:100, objectFit:'contain', borderRadius:4, border:'1px solid #e5e7eb', background:'#fafafa', padding:2, display:'block' }}
        onError={e => { (e.currentTarget as HTMLImageElement).style.display='none' }} />
    }
    // a voucher number ("CSS/HO/26-27/PRO/3") opens that voucher in its screen (Record lookup SQL); not dates like 26/11/2026
    if (config?.recordLookup && onOpenPage && s.length <= 40 && /[a-z]/i.test(s) && /\d$/.test(s) && /^[A-Z0-9][A-Z0-9.-]*(\/[A-Z0-9.-]+)+$/i.test(s))
      return <span className="cb-vno" role="link" title={`Open ${s} in its screen`}
        onClick={e => { e.stopPropagation(); setPopup(null); void lookupRecord(s, '', false, s) }}>{s}</span>
    return <>{s}</>
  }

  return (
    <>
      <style>{`
        @keyframes cbIn { from { opacity:0; transform:translateX(12px) } to { opacity:1; transform:none } }
        @keyframes cbInL { from { opacity:0; transform:translateX(-12px) } to { opacity:1; transform:none } }
        .cb-tab:hover { background: ${primary}22 !important; }
        .cb-vno { color:${primary}; cursor:pointer; text-decoration: underline; text-underline-offset: 2px; }
        .cb-vno:hover { text-decoration-thickness: 2px; }
        .cb-chip:hover { background:${primary}18 !important; border-color:${primary} !important; color:${primary} !important; }
        .cb-send-btn:hover:not(:disabled) { opacity:.85; }
        .cb-tbl th { padding:5px 9px; background:#f3f4f6; font-weight:700; color:#374151; border-bottom:1px solid #e5e7eb; position:sticky; top:0; font-size:11px; text-align:left; white-space:nowrap; }
        .cb-tbl td { padding:5px 9px; font-size:11px; color:#374151; white-space:nowrap; border-bottom:1px solid #f3f4f6; font-variant-numeric:tabular-nums; }
        .cb-tbl tr:nth-child(even) td { background:#fafafa; }
        tr.cb-drill:hover td { background:${primary}14 !important; }
        @keyframes cbPulse { 0%,100% { box-shadow: 0 0 0 0 rgba(220,38,38,.45) } 50% { box-shadow: 0 0 0 6px rgba(220,38,38,0) } }
        tr.cb-drill td:first-child { text-decoration: underline dotted ${primary}88; text-underline-offset: 3px; }
        .cb-dots span { display:inline-block;width:5px;height:5px;border-radius:50%;background:#9ca3af;margin:0 2px;animation:cbDot 1.2s infinite; }
        .cb-dots span:nth-child(2){animation-delay:.2s} .cb-dots span:nth-child(3){animation-delay:.4s}
        @keyframes cbDot{0%,80%,100%{transform:scale(1);opacity:.45}40%{transform:scale(1.4);opacity:1}}
      `}</style>

      {/* ── Row detail popup ── */}
      {popup && (
        <div style={{ position:'fixed', inset:0, zIndex:1400, display:'flex', alignItems:'center', justifyContent:'center', background:'rgba(0,0,0,.35)' }}
          onClick={e => { if (e.target === e.currentTarget) setPopup(null) }}>
          {/* wide enough for a bill list on desktop (was 480 px — always scrolled sideways); near full screen on a phone */}
          <div style={{ background:'#fff', borderRadius:14, boxShadow:'0 12px 48px rgba(0,0,0,.25)', overflow:'hidden',
            resize:'both', minWidth:300, minHeight:200, maxWidth:'96vw', maxHeight:'88vh',
            display:'flex', flexDirection:'column', width:'min(980px, 96vw)' }}>
            <div style={{ display:'flex', alignItems:'center', gap:10, padding:'12px 16px', background:primary, flexShrink:0 }}>
              <span style={{ fontWeight:700, fontSize:13, color:'#fff', flex:1, minWidth:0, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                📊 {popup.slotLabel}{popup.keyword ? <span style={{ fontWeight:400, opacity:.85 }}> — {popup.keyword}</span> : null}
                <span style={{ fontWeight:400, opacity:.75 }}> ({popup.rows.length} row{popup.rows.length !== 1 ? 's' : ''})</span>
              </span>
              <button onClick={() => setPopup(null)} title="Close (Esc)" style={{ border:'none', background:'rgba(255,255,255,.2)', color:'#fff', cursor:'pointer', borderRadius:6, padding:'3px 8px', fontSize:13 }}>✕</button>
            </div>
            {/* Group bar: drag a column header here to group by it (or pick one from the list — touch screens) */}
            {popup.rows.length > 1 && (
              <div
                onDragOver={e => { if (e.dataTransfer.types.includes('text/cb-col')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setPDragOver(true) } }}
                onDragLeave={() => setPDragOver(false)}
                onDrop={e => {
                  e.preventDefault(); setPDragOver(false)
                  const c = e.dataTransfer.getData('text/cb-col')
                  // keep at least one column in the table
                  if (c && popup.headers.includes(c) && popup.headers.filter(h => !pGroup.includes(h)).length > 1) {
                    setPGroup(g => g.includes(c) ? g : [...g, c]); setPCollapsed(new Set())
                  }
                }}
                style={{ display:'flex', alignItems:'center', gap:6, flexWrap:'wrap', padding:'7px 12px', flexShrink:0, fontSize:12,
                  borderBottom:'1px solid #e5e7eb', background: pDragOver ? `${primary}14` : '#fafbff',
                  outline: pDragOver ? `2px dashed ${primary}` : 'none', outlineOffset:-3, minHeight:38 }}>
                <span style={{ color:'#6b7280', fontWeight:600 }}>Group by:</span>
                {pGroup.length === 0 && <span style={{ color:'#9ca3af' }}>drag a column header here</span>}
                {pGroup.map((g, gi) => (
                  <span key={g} style={{ display:'inline-flex', alignItems:'center', gap:4, padding:'2px 4px 2px 9px', borderRadius:12,
                    background:primary, color:'#fff', fontWeight:600 }}>
                    {gi > 0 && <span style={{ opacity:.7, marginRight:2 }}>›</span>}{g}
                    <button type="button" title={`Remove ${g} from grouping`} aria-label={`Remove ${g} from grouping`}
                      onClick={() => { setPGroup(p => p.filter(x => x !== g)); setPCollapsed(new Set()) }}
                      style={{ border:'none', background:'rgba(255,255,255,.25)', color:'#fff', borderRadius:10, width:18, height:18, lineHeight:'16px', cursor:'pointer', fontSize:11, padding:0 }}>✕</button>
                  </span>
                ))}
                {popup.headers.filter(h => !pGroup.includes(h)).length > 1 && (
                  <select value="" aria-label="Add a group column"
                    onChange={e => { const c = e.target.value; if (c) { setPGroup(g => [...g, c]); setPCollapsed(new Set()) } }}
                    style={{ marginLeft:4, width:'auto', flex:'0 0 auto', fontSize:11, padding:'2px 6px', border:'1px solid #e5e7eb', borderRadius:6, background:'#fff', color:'#374151', cursor:'pointer' }}>
                    <option value="">+ Add group</option>
                    {popup.headers.filter(h => !pGroup.includes(h)).map(h => <option key={h} value={h}>{h}</option>)}
                  </select>
                )}
                {chartColumns(popup.rows, popup.headers, popup.chartCfg) && (
                  <span style={{ marginLeft:'auto', order:99 }}>
                    <ViewSwitch value={pView} onChange={setPView} primary={primary} />
                  </span>
                )}
                {pGroup.length > 0 && (
                  <>
                    <button type="button" onClick={() => setPCollapsed(new Set(['__all__']))} style={{ fontSize:11, border:'none', background:'none', color:primary, cursor:'pointer', padding:'0 4px' }}>Collapse all</button>
                    <button type="button" onClick={() => setPCollapsed(new Set())} style={{ fontSize:11, border:'none', background:'none', color:primary, cursor:'pointer', padding:'0 4px' }}>Expand all</button>
                    <button type="button" onClick={() => { setPGroup([]); setPCollapsed(new Set()) }} style={{ fontSize:11, border:'none', background:'none', color:'#ca0c45', cursor:'pointer', padding:'0 4px' }}>Clear</button>
                  </>
                )}
              </div>
            )}
            <div style={{ flex:1, overflow:'auto', padding:0 }}>
              {(() => {
                const allHdrs = popup.headers
                const pNumCols = numColsOf(popup.rows, allHdrs)
                // grouped columns move to the group rows, so they leave the table
                const groups = pGroup.filter(g => allHdrs.includes(g))
                const pHdrs = allHdrs.filter(h => !groups.includes(h))
                // sort: numbers by value ("46,52,070.00"), DD-MM-YYYY dates by date, else text; empty cells last
                const dmy = (s: string) => { const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s.trim()); return m ? +m[3] * 10000 + +m[2] * 100 + +m[1] : null }
                const sortKey = (v: any, num: boolean): number | string | null => {
                  if (v === null || v === undefined || String(v).trim() === '') return null
                  if (num) return Number(String(v).replace(/,/g, ''))
                  const d = dmy(String(v)); return d ?? String(v).toLowerCase()
                }
                const pRows = !pSort ? popup.rows : [...popup.rows].sort((a, b) => {
                  const num = pNumCols.has(pSort.col)
                  const x = sortKey(a[pSort.col], num), y = sortKey(b[pSort.col], num)
                  if (x === null && y === null) return 0
                  if (x === null) return 1
                  if (y === null) return -1
                  const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })
                  return pSort.dir === 'asc' ? c : -c
                })
                const toggleSort = (h: string) => setPSort(s => !s || s.col !== h ? { col: h, dir: 'asc' } : s.dir === 'asc' ? { col: h, dir: 'desc' } : null)
                pShown.current = { rows: pRows, hdrs: allHdrs, num: pNumCols,
                  sum: pRows.length > 1 ? allHdrs.filter((h, ci) => ci > 0 && pNumCols.has(h) && !/day|no\b|no\.|code|id\b|rate|%|age|year|qty\s*per/i.test(h)) : [] }
                if (!pRows.length) return <div style={{ padding:'24px 16px', fontSize:13, color:'#9ca3af', textAlign:'center' }}>No results found.</div>
                // Chart view: with grouping on, one point per value of the first group column (summed); in sort order
                if (pView !== 'table') {
                  const cols = chartColumns(pRows, allHdrs, popup.chartCfg)
                  if (cols) {
                    let cRows = pRows, cHdrs = allHdrs, cCfg: ChatChartCfg = { x: cols.x, y: cols.y }
                    if (groups.length) {
                      const g = groups[0], ys = cols.y.filter(h => h !== g)
                      const agg = new Map<string, Record<string, any>>()
                      for (const r of pRows) {
                        const k = String(r[g] ?? '')
                        const a = agg.get(k) ?? { [g]: k, ...Object.fromEntries(ys.map(h => [h, 0])) }
                        for (const h of ys) a[h] += chartNum(r[h])
                        agg.set(k, a)
                      }
                      cRows = [...agg.values()]; cHdrs = [g, ...ys]; cCfg = { x: g, y: ys }
                    }
                    return (
                      <div style={{ padding:'12px 12px 4px' }}>
                        <ChatbotChart rows={cRows} headers={cHdrs} type={pView} cfg={cCfg} height={Math.max(300, Math.min(520, window.innerHeight * 0.55))} />
                        {groups.length > 0 && <div style={{ fontSize:11, color:'#9ca3af', textAlign:'center', marginTop:4 }}>Grouped by {groups[0]} — totals per {groups[0]}</div>}
                      </div>
                    )
                  }
                }
                // Total row: amount / count columns only (not days, codes, numbers, rates)
                const toNum = (v: any) => Number(String(v ?? '').replace(/,/g, '')) || 0
                const sumCols = pRows.length > 1
                  ? pHdrs.filter((h, ci) => ci > 0 && pNumCols.has(h) && !/day|no\b|no\.|code|id\b|rate|%|age|year|qty\s*per/i.test(h))
                  : []
                const fmtTotal = (h: string, rows: any[] = pRows) => {
                  const dec = popup.rows.some(r => /\.\d/.test(String(r[h] ?? '')))
                  return rows.reduce((s, r) => s + toNum(r[h]), 0)
                    .toLocaleString('en-IN', { minimumFractionDigits: dec ? 2 : 0, maximumFractionDigits: dec ? 2 : 0 })
                }
                // Split rows into groups for one level: values in sort order (the sorted column's direction when
                // grouping by it, else ascending); rows keep the current sort inside each group
                const splitBy = (rows: any[], col: string) => {
                  const m = new Map<string, any[]>()
                  for (const r of rows) { const k = String(r[col] ?? ''); if (!m.has(k)) m.set(k, []); m.get(k)!.push(r) }
                  const num = pNumCols.has(col), dir = pSort?.col === col && pSort.dir === 'desc' ? -1 : 1
                  return [...m.entries()].sort(([a], [b]) => {
                    const x = sortKey(a, num), y = sortKey(b, num)
                    if (x === null) return 1
                    if (y === null) return -1
                    return dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true }))
                  })
                }
                const allCollapsed = pCollapsed.has('__all__')
                const toggleGroup = (key: string) => setPCollapsed(prev => {
                  // "Collapse all" → expanding one group opens just that one (others stay shut)
                  const n = new Set(prev)
                  if (n.has('__all__')) { n.delete('__all__'); for (const k of groupKeys) n.add(k); n.delete(key); return n }
                  if (n.has(key)) n.delete(key); else n.add(key)
                  return n
                })
                const groupKeys: string[] = []
                // first column stays visible while scrolling sideways
                const stick = (ci: number, bg: string): React.CSSProperties =>
                  ci === 0 ? { position:'sticky', left:0, background:bg, zIndex:1, boxShadow:'1px 0 0 #e5e7eb' } : {}
                const cell: React.CSSProperties = { padding:'8px 14px', whiteSpace:'nowrap', fontVariantNumeric:'tabular-nums', verticalAlign:'middle' }
                return (
                  <table style={{ width:'100%', borderCollapse:'separate', borderSpacing:0, fontSize:13 }}>
                    <thead>
                      <tr>{pHdrs.map((h, ci) => {
                        const on = pSort?.col === h
                        return (
                          <th key={h} onClick={() => toggleSort(h)}
                            draggable={popup.rows.length > 1}
                            onDragStart={e => { e.dataTransfer.setData('text/cb-col', h); e.dataTransfer.effectAllowed = 'move' }}
                            title={(on ? (pSort!.dir === 'asc' ? 'Sorted ascending — click for descending' : 'Sorted descending — click to clear') : 'Click to sort') + (popup.rows.length > 1 ? ' · drag to "Group by" to group' : '')}
                            aria-sort={on ? (pSort!.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                            style={{ ...cell, padding:'9px 14px', background:'#f3f4f6', fontWeight:700, color:'#374151', borderBottom:'2px solid #e5e7eb', cursor:'pointer', userSelect:'none',
                            textAlign: pNumCols.has(h) ? 'right' : 'left', position:'sticky', top:0, zIndex: ci === 0 ? 3 : 2, ...(ci === 0 ? { left:0, boxShadow:'1px 0 0 #e5e7eb' } : {}) }}>
                            {h}<span style={{ marginLeft:4, opacity: on ? 1 : .35, fontSize:10 }}>{on ? (pSort!.dir === 'asc' ? '▲' : '▼') : '⇅'}</span>
                          </th>
                        )
                      })}</tr>
                    </thead>
                    <tbody>{(() => {
                      const out: JSX.Element[] = []
                      let n = 0
                      const dataRow = (row: any, key: string, level: number) => {
                        const bg = n++ % 2 === 0 ? '#fff' : '#fafafa'
                        const dr = popup.src?.drill
                        out.push(
                          <tr key={key} className={dr ? 'cb-drill' : undefined}
                            onClick={dr ? () => { const m = popup.src!; setPopup(null); drillRow(m, row) } : undefined}
                            title={dr ? `Show ${dr.label} for ${row[dr.column] ?? ''}` : undefined}
                            style={dr ? { cursor: 'pointer' } : undefined}>
                            {pHdrs.map((h, ci) => (
                              <td key={h} style={{ ...cell, background:bg, borderBottom:'1px solid #f3f4f6', color:'#0d1a3a',
                                textAlign: pNumCols.has(h) ? 'right' : 'left', ...stick(ci, bg),
                                ...(ci === 0 && level ? { paddingLeft: 14 + level * 18 } : {}) }}>
                                {renderCell(row[h])}
                              </td>
                            ))}
                          </tr>
                        )
                      }
                      // group header row: "▾ Party: Vetri Steels (2)" + subtotals in the amount columns
                      const walk = (rows: any[], level: number, path: string) => {
                        if (level >= groups.length) { rows.forEach((r, i) => dataRow(r, `${path}#${i}`, level)); return }
                        const col = groups[level]
                        for (const [val, gRows] of splitBy(rows, col)) {
                          const key = `${path}/${col}=${val}`
                          groupKeys.push(key)
                          const shut = allCollapsed || pCollapsed.has(key)
                          const bg = level === 0 ? '#eef2ff' : '#f5f7ff'
                          out.push(
                            <tr key={`g${key}`} onClick={() => toggleGroup(key)} style={{ cursor:'pointer' }} aria-expanded={!shut}>
                              {pHdrs.map((h, ci) => (
                                <td key={h} style={{ ...cell, background:bg, fontWeight:700, color:'#0d1a3a', borderBottom:'1px solid #e0e7ff',
                                  textAlign: ci === 0 ? 'left' : pNumCols.has(h) ? 'right' : 'left', ...stick(ci, bg),
                                  ...(ci === 0 ? { paddingLeft: 10 + level * 18 } : {}) }}>
                                  {ci === 0
                                    ? <><span style={{ display:'inline-block', width:14, color:primary }}>{shut ? '▸' : '▾'}</span>
                                        <span style={{ color:'#6b7280', fontWeight:600 }}>{col}:</span> {val === '' ? '(blank)' : val}
                                        <span style={{ color:'#6b7280', fontWeight:500 }}> ({gRows.length})</span></>
                                    : sumCols.includes(h) ? fmtTotal(h, gRows) : ''}
                                </td>
                              ))}
                            </tr>
                          )
                          if (!shut) walk(gRows, level + 1, key)
                        }
                      }
                      walk(pRows, 0, '')
                      return out
                    })()}</tbody>
                    {sumCols.length > 0 && (
                      <tfoot>
                        <tr>{pHdrs.map((h, ci) => (
                          <td key={h} style={{ ...cell, position:'sticky', bottom:0, zIndex: ci === 0 ? 3 : 2, background:'#eef2ff', fontWeight:700, color:'#0d1a3a',
                            borderTop:'2px solid #c7d2fe', textAlign: pNumCols.has(h) ? 'right' : 'left', ...(ci === 0 ? { left:0, boxShadow:'1px 0 0 #e5e7eb' } : {}) }}>
                            {ci === 0 ? 'Total' : sumCols.includes(h) ? fmtTotal(h) : ''}
                          </td>
                        ))}</tr>
                      </tfoot>
                    )}
                  </table>
                )
              })()}
            </div>
            <div style={{ padding:'8px 16px', borderTop:'1px solid #e5e7eb', fontSize:11, color:'#9ca3af', flexShrink:0, display:'flex', alignItems:'center', gap:10, flexWrap:'wrap' }}>
              {popup.link && (
                <button type="button" onClick={() => {
                    const lk = popup.link!
                    setPopup(null); onOpenPage?.(lk.type, lk.page, lk.params)
                    if (window.innerWidth < 768) onClose()
                  }}
                  style={{ padding:'4px 10px', borderRadius:12, border:`1px solid ${primary}`, background:'#fff', color:primary, fontSize:11, fontWeight:600, cursor:'pointer' }}>
                  {popup.link.label} ↗
                </button>
              )}
              {popup.rows.length > 0 && (
                <>
                  <button type="button" onClick={() => exportExcel('xlsx')} title="Download these rows as an Excel file"
                    style={{ padding:'4px 10px', borderRadius:12, border:'1px solid #16a34a', background:'#fff', color:'#15803d', fontSize:11, fontWeight:600, cursor:'pointer' }}>
                    ⬇ Excel
                  </button>
                  <button type="button" onClick={() => exportExcel('pdf')} title="Download these rows as a PDF file"
                    style={{ padding:'4px 10px', borderRadius:12, border:'1px solid #dc2626', background:'#fff', color:'#b91c1c', fontSize:11, fontWeight:600, cursor:'pointer' }}>
                    ⬇ PDF
                  </button>
                  <button type="button" onClick={copyRows} title="Copy as a table (paste into Excel / Sheets)"
                    style={{ padding:'4px 10px', borderRadius:12, border:'1px solid #e5e7eb', background:'#fff', color:'#374151', fontSize:11, fontWeight:600, cursor:'pointer' }}>
                    {copied ? '✓ Copied' : '⧉ Copy'}
                  </button>
                </>
              )}
              <span style={{ marginLeft:'auto' }}>Esc to close · drag the bottom-right corner to resize</span>
            </div>
          </div>
        </div>
      )}

      {/* ── Collapsed tab — round icon at bottom right ── */}
      {!open && (
        <div onClick={onOpen} title={alerts.length ? `Open Chatbot — ${alerts.map(a => `${a.label} ${a.count}`).join(' · ')}` : 'Open Chatbot'}
          style={{
            position: 'fixed', bottom: 24, ...(onLeft ? { left: 24 } : { right: 24 }),
            zIndex: 500, cursor: 'pointer',
            width: 52, height: 52, borderRadius: '50%',
            background: primary,
            boxShadow: '0 4px 16px rgba(0,0,0,.2)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 22, userSelect: 'none' as const,
            transition: 'transform .15s, box-shadow .15s',
          }}
          onMouseEnter={e => { e.currentTarget.style.transform = 'scale(1.08)'; e.currentTarget.style.boxShadow = '0 6px 20px rgba(0,0,0,.25)' }}
          onMouseLeave={e => { e.currentTarget.style.transform = 'scale(1)'; e.currentTarget.style.boxShadow = '0 4px 16px rgba(0,0,0,.2)' }}>
          🤖
          {/* 🔔 alert badge: how many alert items (warning = red) */}
          {alerts.length > 0 && (
            <span aria-label={`${alerts.length} chatbot alert${alerts.length > 1 ? 's' : ''}`}
              style={{ position:'absolute', top:-3, right:-3, minWidth:20, height:20, padding:'0 5px', borderRadius:10, fontSize:11, fontWeight:700,
                lineHeight:'20px', textAlign:'center', color:'#fff', border:'2px solid #fff',
                background: alerts.some(a => a.level !== 'info') ? '#dc2626' : '#2563eb' }}>{alerts.length}</span>
          )}
        </div>
      )}

      {/* ── Expanded panel sliding from right ── */}
      {open && (
        <div style={{
          position: 'fixed', ...(onLeft ? { left: 0 } : { right: 0 }), top: 0, bottom: 0,
          width: panelW, zIndex: 1100,
          display: 'flex', flexDirection: 'column',
          background: '#fff',
          // the border and the shadow face the page, so both flip with the panel
          ...(onLeft
            ? { borderRight: '1px solid #e5e7eb', boxShadow: '4px 0 24px rgba(0,0,0,.12)' }
            : { borderLeft:  '1px solid #e5e7eb', boxShadow: '-4px 0 24px rgba(0,0,0,.12)' }),
          animation: onLeft ? 'cbInL .18s ease' : 'cbIn .18s ease',
        }}>
          {/* Header */}
          <div style={{ display:'flex', alignItems:'center', gap:10, padding:'10px 14px', background:primary, flexShrink:0 }}>
            <div style={{ width:30, height:30, borderRadius:'50%', background:'rgba(255,255,255,.18)', display:'flex', alignItems:'center', justifyContent:'center', fontSize:16 }}>🤖</div>
            <div style={{ flex:1 }}>
              <div style={{ fontWeight:700, fontSize:13, color:'#fff', lineHeight:1 }}>{config?.botName || 'CSS Assistant'}</div>
              <div style={{ fontSize:10, color:'rgba(255,255,255,.65)', marginTop:1 }}>Data query assistant</div>
            </div>
            {/* 🔊 answers to spoken questions are read aloud */}
            {canSpeak && (
              <button onClick={() => { const v = !ttsOn; setTtsOn(v); try { localStorage.setItem('cb_tts', v ? '1' : '0') } catch { /* ignore */ } if (!v) window.speechSynthesis.cancel() }}
                title={ttsOn ? 'Answers to spoken questions are read aloud — click to turn off' : 'Read answers to spoken questions aloud'}
                aria-pressed={ttsOn}
                style={{ background:'rgba(255,255,255,.15)', border:'none', color:'#fff', cursor:'pointer', borderRadius:6, padding:'4px 8px', fontSize:12, lineHeight:1, fontFamily:'inherit', marginRight:4, opacity: ttsOn ? 1 : .6 }}>
                {ttsOn ? '🔊' : '🔇'}
              </button>
            )}
            {/* Collapse button — same style as API Helpers */}
            <button onClick={() => { setMessages(config ? [{ id: uid(), role: 'bot', text: config.welcome }] : []); setSelectedSlot(null); setPending(null); setInput('') }}
              title="Clear chat"
              style={{ background:'rgba(255,255,255,.15)', border:'none', color:'#fff', cursor:'pointer', borderRadius:6, padding:'4px 8px', fontSize:12, lineHeight:1, fontFamily:'inherit', marginRight:4 }}>
              🗑
            </button>
            <button onClick={onClose} title="Close chatbot"
              style={{ background:'rgba(255,255,255,.15)', border:'none', color:'#fff', cursor:'pointer', borderRadius:6, padding:'4px 8px', fontSize:13, lineHeight:1, fontFamily:'inherit' }}>
              ✕
            </button>
          </div>

          {/* Messages */}
          <div style={{ flex:1, overflowY:'auto', padding:'12px 12px 6px', display:'flex', flexDirection:'column', gap:8 }}>
            {messages.map(msg => (
              <div key={msg.id} style={{ display:'flex', flexDirection:'column', alignItems: msg.role==='user' ? 'flex-end' : 'flex-start' }}>
                {msg.role === 'bot' && !msg.loading && (
                  <div style={{ display:'flex', alignItems:'flex-end', gap:6, maxWidth:'95%' }}>
                    <div style={{ width:24, height:24, borderRadius:'50%', background:primary, display:'flex', alignItems:'center', justifyContent:'center', fontSize:12, flexShrink:0 }}>🤖</div>
                    <div>
                      {msg.text && (
                        <div style={{
                          padding:'8px 12px', borderRadius:'4px 14px 14px 14px', fontSize:12, lineHeight:1.55,
                          background: msg.error ? '#fff5f5' : '#f3f4f6',
                          color: msg.error ? '#ca0c45' : '#0d1a3a',
                          border: msg.error ? '1px solid #fca5a5' : 'none',
                        }}>{msg.text}</div>
                      )}
                      {msg.rows !== undefined && (
                        <div style={{ borderRadius:'4px 14px 14px 14px', border:'1px solid #e5e7eb', overflow:'hidden', maxWidth: panelW - 60 }}>
                          {msg.slotLabel && (
                            <div onClick={() => setPopup({ rows: msg.rows||[], headers: msg.headers||[], slotLabel: msg.slotLabel||'', keyword: msg.slotKeyword, link: msg.link, view: msg.view, chartCfg: msg.chartCfg, src: msg })}
                              style={{ padding:'5px 10px', background:primary, color:'#fff', fontSize:11, fontWeight:700, display:'flex', justifyContent:'space-between', alignItems:'center', cursor:'pointer' }}
                              title="Click to view full result">
                              <span>
                                📊 {msg.slotLabel}
                                {msg.slotKeyword && <span style={{ fontWeight:400, opacity:.85, marginLeft:5 }}>{msg.slotKeyword}</span>}
                              </span>
                              <span style={{ opacity:.7, flexShrink:0, marginLeft:8 }}>{(msg.rows||[]).length} row{(msg.rows||[]).length!==1?'s':''} ↗</span>
                            </div>
                          )}
                          {chartColumns(msg.rows, msg.headers || [], msg.chartCfg) && (
                            <ViewSwitch value={msg.view || 'table'} primary={primary} compact
                              onChange={v => setMessages(prev => prev.map(m => m.id === msg.id ? { ...m, view: v } : m))} />
                          )}
                          {msg.rows.length === 0
                            ? <div style={{ padding:'8px 10px', fontSize:11, color:'#9ca3af', background:'#fafafa' }}>No results found.</div>
                            : (msg.view && msg.view !== 'table' && chartColumns(msg.rows, msg.headers || [], msg.chartCfg))
                            ? <div style={{ padding:'4px 4px 0', background:'#fff', cursor:'pointer' }} title="Click to view full result"
                                onClick={() => setPopup({ rows: msg.rows||[], headers: msg.headers||[], slotLabel: msg.slotLabel||'', keyword: msg.slotKeyword, link: msg.link, view: msg.view, chartCfg: msg.chartCfg, src: msg })}>
                                <ChatbotChart rows={msg.rows} headers={msg.headers || []} type={msg.view} cfg={msg.chartCfg} height={190} compact />
                              </div>
                            : <div style={{ overflowX:'auto', maxHeight:180 }}>
                                <table className="cb-tbl" style={{ borderCollapse:'collapse', width:'100%' }}>
                                  {(()=>{
                                    const rows2 = msg.rows || []
                                    const hdrs = msg.headers || []
                                    // numeric columns (incl. "46,52,070.00") right-aligned, header with them
                                    const numCols = numColsOf(rows2, hdrs)
                                    return <>
                                      <thead><tr>{hdrs.map(h=>(
                                        <th key={h} style={{ textAlign: numCols.has(h) ? 'right' : 'left' }}>{h}</th>
                                      ))}</tr></thead>
                                      <tbody>{rows2.map((row,i)=>(
                                        <tr key={i} className={msg.drill ? 'cb-drill' : undefined}
                                          onClick={msg.drill ? () => drillRow(msg, row) : undefined}
                                          title={msg.drill ? `Show ${msg.drill.label} for ${row[msg.drill.column] ?? ''}` : undefined}
                                          style={msg.drill ? { cursor:'pointer' } : undefined}>
                                          {hdrs.map(h=>(
                                            <td key={h} style={{ textAlign: numCols.has(h) ? 'right' : 'left', verticalAlign:'middle' }}>{renderCell(row[h])}</td>
                                          ))}
                                        </tr>
                                      ))}</tbody>
                                    </>
                                  })()}
                                </table>
                              </div>
                          }
                          {msg.rows.length > 0 && (
                            <div style={{ display:'flex', justifyContent:'flex-end', gap:4, padding:'3px 6px', background:'#f8fafc', borderTop:'1px solid #eef0f4' }}>
                              {(['xlsx', 'pdf'] as const).map(k => (
                                <button key={k} type="button" className="cb-dl" title={`Download as ${k === 'xlsx' ? 'Excel' : 'PDF'}`} aria-label={`Download as ${k === 'xlsx' ? 'Excel' : 'PDF'}`}
                                  onClick={e => { e.stopPropagation(); void downloadAoa(rowsAoa(msg.rows || [], msg.headers), msg.slotLabel || 'Chatbot', k) }}
                                  style={{ height:20, padding:'0 7px', borderRadius:5, cursor:'pointer', fontSize:10, fontWeight:600, lineHeight:1,
                                    border:`1px solid ${k === 'xlsx' ? '#16a34a' : '#dc2626'}55`, background:'#fff', color: k === 'xlsx' ? '#15803d' : '#b91c1c' }}>
                                  ⬇ {k === 'xlsx' ? 'Excel' : 'PDF'}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      {msg.summaryChips && msg.summaryChips.length > 0 && (
                        <div style={{ display:'flex', flexWrap:'wrap', gap:6, marginTop:6, maxWidth: panelW - 60 }}>
                          {msg.summaryChips.map(c => (
                            <button key={`${c.slotId}#${c.subId}`} type="button" className="cb-chip" disabled={busy} onClick={() => openAlert(c, '📋')}
                              title={`Show ${c.label}`}
                              style={{ padding:'5px 11px', borderRadius:14, border:`1px solid ${primary}55`, background:'#fff', color:primary, fontSize:11.5, fontWeight:600, cursor:'pointer' }}>
                              {c.label} · {c.count}
                            </button>
                          ))}
                        </div>
                      )}
                      {msg.link && (
                        <button type="button" onClick={() => {
                            onOpenPage?.(msg.link!.type, msg.link!.page, msg.link!.params)
                            // on a phone the panel covers the whole page — close it so the opened tab is seen
                            if (window.innerWidth < 768) onClose()
                          }}
                          style={{ marginTop:5, padding:'4px 10px', borderRadius:12, border:`1px solid ${primary}`, background:'#fff',
                                   color:primary, fontSize:11, fontWeight:600, cursor:'pointer' }}
                          title={`Open ${msg.link.page} in a new tab`}>
                          {msg.link.label} ↗
                        </button>
                      )}
                      {msg.pageChoices && (
                        <div style={{ display:'flex', flexWrap:'wrap', gap:6, marginTop:6, maxWidth: panelW - 60 }}>
                          {msg.pageChoices.map((pc, pi) => (
                            <button key={`${pc.page}#${pc.params?._recid ?? pi}`} type="button" className="cb-chip"
                              onClick={() => { if (pc.print && pc.params?._recid) openRecord(pc.page, String(pc.params._recid), true); else { onOpenPage?.(pc.type, pc.page, pc.params, pc.lcate); if (window.innerWidth < 768) onClose() } }}
                              style={{ padding:'5px 11px', borderRadius:14, border:`1px solid ${primary}55`, background:'#fff', color:primary, fontSize:11.5, fontWeight:600, cursor:'pointer' }}>
                              {pc.caption} ↗
                            </button>
                          ))}
                        </div>
                      )}
                      {msg.choices && (
                        <div style={{ display:'flex', flexWrap:'wrap', gap:6, marginTop:6, maxWidth: panelW - 60 }}>
                          {msg.choices.items.map(it => (
                            <button key={it.id} type="button" disabled={busy} onClick={() => pickChoice(msg.choices!, it)}
                              className="cb-chip"
                              title={it.needsText ? `${it.label} — you will be asked to type a name or code` : `Show ${it.label}`}
                              style={{ padding:'5px 11px', borderRadius:14, border:`1px solid ${primary}55`, background:'#fff',
                                       color:primary, fontSize:11.5, fontWeight:600, cursor: busy ? 'wait' : 'pointer' }}>
                              {it.label}{it.needsText ? ' …' : ''}
                            </button>
                          ))}
                        </div>
                      )}
                      {msg.ai && msg.ai.state !== 'done' && (
                        <button type="button" onClick={() => askInsight(msg.id)} disabled={msg.ai.state === 'loading'}
                          style={{ marginTop:5, marginLeft: msg.link ? 6 : 0, padding:'4px 10px', borderRadius:12, border:'1px solid #c4b5fd',
                                   background:'#f5f3ff', color:'#6d28d9', fontSize:11, fontWeight:600, cursor: msg.ai.state === 'loading' ? 'wait' : 'pointer' }}
                          title="Ask AI (Claude) for insights on this result">
                          {msg.ai.state === 'loading' ? '✨ Thinking…' : msg.ai.state === 'error' ? '✨ Retry AI Insight' : '✨ AI Insight'}
                        </button>
                      )}
                      {msg.ai?.text && (
                        <div style={{ marginTop:6, padding:'8px 12px', borderRadius:'4px 14px 14px 14px', fontSize:12, lineHeight:1.55, whiteSpace:'pre-wrap',
                          maxWidth: panelW - 60,
                          background: msg.ai.state === 'error' ? '#fff5f5' : '#f5f3ff',
                          color: msg.ai.state === 'error' ? '#ca0c45' : '#3b0764',
                          border: `1px solid ${msg.ai.state === 'error' ? '#fca5a5' : '#ddd6fe'}` }}>
                          {msg.ai.state === 'done' && <div style={{ fontSize:10, fontWeight:700, color:'#7c3aed', marginBottom:3, letterSpacing:.3 }}>✨ AI INSIGHT</div>}
                          {msg.ai.text}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {msg.role === 'bot' && msg.loading && (
                  <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                    <div style={{ width:24, height:24, borderRadius:'50%', background:primary, display:'flex', alignItems:'center', justifyContent:'center', fontSize:12 }}>🤖</div>
                    <div style={{ padding:'9px 12px', borderRadius:'4px 14px 14px 14px', background:'#f3f4f6' }}>
                      <div className="cb-dots"><span/><span/><span/></div>
                    </div>
                  </div>
                )}

                {msg.role === 'user' && (
                  <div style={{
                    padding:'8px 12px', fontSize:12, lineHeight:1.55,
                    background:primary, color:'#fff',
                    borderRadius:'14px 4px 14px 14px', maxWidth:'75%',
                  }}>{msg.text}</div>
                )}
              </div>
            ))}
            <div ref={bottomRef} />
          </div>

          {/* 🔔 alerts — click shows the answer */}
          {alerts.length > 0 && !busy && (
            <div style={{ padding:'6px 12px 0', display:'flex', gap:5, flexWrap:'nowrap', overflowX:'auto', borderTop:'1px solid #f3f4f6', flexShrink:0, background:'#fafafa' }}>
              <span style={{ fontSize:10, color:'#9ca3af', alignSelf:'center', marginRight:2, flexShrink:0 }}>🔔 Alerts:</span>
              {alerts.map(a => {
                const warn = a.level !== 'info'
                return (
                  <button key={a.slotId + a.subId} type="button" onClick={() => openAlert(a)} title={`Show ${a.label}`}
                    style={{ flexShrink:0, display:'inline-flex', alignItems:'center', gap:6, padding:'3px 4px 3px 10px', borderRadius:12, cursor:'pointer', fontSize:11,
                      border:`1px solid ${warn ? '#fca5a5' : '#bfdbfe'}`, background: warn ? '#fef2f2' : '#eff6ff', color: warn ? '#b91c1c' : '#1d4ed8' }}>
                    {a.label}
                    <span style={{ minWidth:18, padding:'0 5px', borderRadius:9, fontWeight:700, color:'#fff', background: warn ? '#dc2626' : '#2563eb', lineHeight:'16px' }}>{a.count}</span>
                  </button>
                )
              })}
            </div>
          )}

          {/* ⭐ favourite + recent questions (this user, this browser) — click runs it again */}
          {(favs.length > 0 || recents.length > 0) && !busy && (
            <div style={{ padding:'6px 12px 0', display:'flex', gap:5, flexWrap:'nowrap', overflowX:'auto', borderTop:'1px solid #f3f4f6', flexShrink:0, background:'#fafafa' }}>
              <span style={{ fontSize:10, color:'#9ca3af', alignSelf:'center', marginRight:2, flexShrink:0 }}>{favs.length ? '⭐ / Recent:' : 'Recent:'}</span>
              {[...favs, ...recents.filter(r => !favs.some(f => f.key === r.key))].slice(0, 8).map(e => {
                const fav = favs.some(f => f.key === e.key)
                return (
                  <span key={e.key} style={{ display:'inline-flex', alignItems:'center', flexShrink:0, borderRadius:12, overflow:'hidden',
                    border:`1px solid ${fav ? '#f59e0b' : '#e5e7eb'}`, background: fav ? '#fffbeb' : '#fff' }}>
                    <button type="button" onClick={() => rerun(e)} title={`Ask again: ${e.show}`}
                      style={{ border:'none', background:'transparent', padding:'3px 4px 3px 9px', fontSize:11, color:'#374151', cursor:'pointer', maxWidth:180, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                      {e.show}
                    </button>
                    <button type="button" onClick={() => toggleFav(e)} aria-label={fav ? `Remove ${e.show} from favourites` : `Add ${e.show} to favourites`}
                      title={fav ? 'Remove from favourites' : 'Add to favourites'}
                      style={{ border:'none', background:'transparent', padding:'3px 7px 3px 2px', fontSize:11, color: fav ? '#f59e0b' : '#9ca3af', cursor:'pointer' }}>
                      {fav ? '★' : '☆'}
                    </button>
                  </span>
                )
              })}
            </div>
          )}

          {/* Slot suggestion chips — always visible so user knows what to ask */}
          {config?.slots && config.slots.length > 0 && !busy && (
            <div style={{ padding:'6px 12px 6px', display:'flex', gap:5, flexWrap:'wrap', borderTop:'1px solid #f3f4f6', flexShrink:0, background:'#fafafa' }}>
              <span style={{ fontSize:10, color:'#9ca3af', alignSelf:'center', marginRight:2, flexShrink:0 }}>Try:</span>
              {config.slots.map(s => (
                <button key={s.id}
                  onClick={() => {
                    setSelectedSlot(selectedSlot === s.id ? null : s.id)
                    inputRef.current?.focus()
                  }}
                  onDoubleClick={e => { e.preventDefault(); setSelectedSlot(s.id); send(s.keywords[0] || s.label, s.id) }}
                  title={selectedSlot === s.id ? 'Active — type anything and send · Double-click to run now · Click to deselect' : 'Click to select · Double-click to run now'}
                  style={{
                    fontSize:11, padding:'4px 11px', borderRadius:20,
                    border: `1px solid ${selectedSlot === s.id ? primary : '#e5e7eb'}`,
                    background: selectedSlot === s.id ? primary : '#fff',
                    color: selectedSlot === s.id ? '#fff' : '#374151',
                    cursor:'pointer', fontWeight:600,
                    transition:'all .12s', fontFamily:'inherit',
                  }}>{s.hint || s.label}</button>
              ))}
            </div>
          )}

          {/* the period picked with 📅 — goes with every question until cleared */}
          {dateSel && (
            <div style={{ display:'flex', alignItems:'center', gap:6, padding:'5px 12px 0', background:'#fafafa', borderTop:'1px solid #e5e7eb', flexShrink:0 }}>
              <span style={{ display:'inline-flex', alignItems:'center', gap:5, fontSize:11, fontWeight:600, color:primary, background:`${primary}12`,
                border:`1px solid ${primary}40`, borderRadius:12, padding:'2px 4px 2px 9px' }}>
                📅 {dateSel.label}
                <button type="button" onClick={() => applyDates(null)} aria-label="Clear date" title="Clear date (back to today)"
                  style={{ border:'none', background:'transparent', color:primary, cursor:'pointer', fontSize:12, padding:'0 4px', lineHeight:1 }}>✕</button>
              </span>
              <span style={{ fontSize:10, color:'#9ca3af' }}>applies to the next questions</span>
            </div>
          )}
          {/* Input with keyword suggestions for selected slot */}
          <div style={{ padding:'10px 12px', borderTop: dateSel ? 'none' : '1px solid #e5e7eb', display:'flex', gap:7, alignItems:'center', flexShrink:0, background:'#fafafa', position:'relative' }}>
            {/* 📅 date picker popover */}
            {dateOpen && (
              <div role="dialog" aria-label="Pick a date or period"
                style={{ position:'absolute', bottom:'100%', left:8, right:8, marginBottom:4, zIndex:12, background:'#fff', border:'1px solid #e5e7eb',
                  borderRadius:10, boxShadow:'0 -6px 20px rgba(0,0,0,.12)', padding:12, fontSize:12, color:'#374151' }}>
                <div style={{ display:'flex', gap:6, marginBottom:10 }}>
                  {([['ason', 'As on date'], ['range', 'From – To']] as const).map(([k, l]) => (
                    <button key={k} type="button" onClick={() => setDMode(k)} aria-pressed={dMode === k}
                      style={{ flex:1, padding:'5px 8px', borderRadius:7, cursor:'pointer', fontSize:12, fontWeight:600,
                        border:`1px solid ${dMode === k ? primary : '#e5e7eb'}`, background: dMode === k ? primary : '#fff', color: dMode === k ? '#fff' : '#374151' }}>{l}</button>
                  ))}
                </div>
                <div style={{ display:'flex', gap:8, flexWrap:'wrap', alignItems:'flex-end' }}>
                  {dMode === 'range' && (
                    <label style={{ display:'flex', flexDirection:'column', gap:3, flex:'1 1 120px', fontSize:11, color:'#6b7280' }}>From
                      <input type="date" value={dFrom} max={dTo || undefined} onChange={e => setDFrom(e.target.value)}
                        style={{ padding:'6px 8px', border:'1px solid #e5e7eb', borderRadius:7, fontSize:12, fontFamily:'inherit' }} />
                    </label>
                  )}
                  <label style={{ display:'flex', flexDirection:'column', gap:3, flex:'1 1 120px', fontSize:11, color:'#6b7280' }}>{dMode === 'range' ? 'To' : 'As on'}
                    <input type="date" value={dTo} min={dMode === 'range' ? dFrom || undefined : undefined} max={isoD(new Date())} onChange={e => setDTo(e.target.value)}
                      style={{ padding:'6px 8px', border:'1px solid #e5e7eb', borderRadius:7, fontSize:12, fontFamily:'inherit' }} />
                  </label>
                </div>
                <div style={{ display:'flex', gap:5, flexWrap:'wrap', marginTop:10 }}>
                  {([['today', 'Today'], ['thismonth', 'This month'], ['lastmonth', 'Last month'], ['fy', 'This FY']] as const).map(([k, l]) => (
                    <button key={k} type="button" onClick={() => quick(k)} className="cb-chip"
                      style={{ padding:'3px 9px', borderRadius:12, border:'1px solid #e5e7eb', background:'#fff', color:'#374151', fontSize:11, cursor:'pointer' }}>{l}</button>
                  ))}
                </div>
                <div style={{ display:'flex', gap:6, justifyContent:'flex-end', marginTop:12 }}>
                  {dateSel && <button type="button" onClick={() => applyDates(null)}
                    style={{ padding:'5px 10px', borderRadius:7, border:'1px solid #e5e7eb', background:'#fff', color:'#ca0c45', fontSize:12, cursor:'pointer', marginRight:'auto' }}>Clear</button>}
                  <button type="button" onClick={() => setDateOpen(false)}
                    style={{ padding:'5px 10px', borderRadius:7, border:'1px solid #e5e7eb', background:'#fff', color:'#374151', fontSize:12, cursor:'pointer' }}>Cancel</button>
                  <button type="button" disabled={!dTo || (dMode === 'range' && (!dFrom || dFrom > dTo))}
                    onClick={() => applyDates(mkPeriod(dMode === 'range' ? dFrom : '', dTo))}
                    style={{ padding:'5px 12px', borderRadius:7, border:'none', background:primary, color:'#fff', fontSize:12, fontWeight:600, cursor:'pointer',
                      opacity: !dTo || (dMode === 'range' && (!dFrom || dFrom > dTo)) ? .5 : 1 }}>Use date</button>
                </div>
              </div>
            )}
            {/* Value suggestions for the asked text (ledger / party name or code) */}
            {pending && valSug.length > 0 && (
              <div role="listbox" aria-label={`${pending.label} suggestions`}
                style={{ position:'absolute', bottom:'100%', left:12, right:50, maxHeight:220, overflowY:'auto', background:'#fff', border:'1px solid #e5e7eb', borderRadius:8, zIndex:10, marginBottom:4, boxShadow:'0 -4px 16px rgba(0,0,0,.1)' }}>
                {valSug.map((s, i) => (
                  <div key={s.value + i} role="option" aria-selected={i === valIdx}
                    onMouseDown={e => { e.preventDefault(); setValSug([]); send(s.value) }}
                    onMouseEnter={() => setValIdx(i)}
                    style={{ padding:'7px 14px', cursor:'pointer', fontSize:12, color: i===valIdx ? primary : '#374151', background: i===valIdx ? primary+'12' : 'transparent',
                      borderLeft: i===valIdx ? `3px solid ${primary}` : '3px solid transparent', fontWeight: i===valIdx ? 700 : 400, borderBottom:'1px solid #f3f4f6',
                      whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
                    {s.label}
                  </div>
                ))}
              </div>
            )}
            {/* Keyword suggestion list — shows when slot selected and user is typing */}
            {selectedSlot && suggest.length > 0 && (
              <div style={{ position:'absolute', bottom:'100%', left:12, right:50, background:'#fff', border:'1px solid #e5e7eb', borderRadius:8, overflow:'hidden', zIndex:10, marginBottom:4, boxShadow:'0 -4px 16px rgba(0,0,0,.1)' }}>
                {suggest.map((kw, i) => (
                  <div key={kw}
                    onMouseDown={e => { e.preventDefault(); setInput(kw); setSuggest([]); setSuggestIdx(0); inputRef.current?.focus() }}
                    onMouseEnter={() => setSuggestIdx(i)}
                    style={{ padding:'8px 14px', cursor:'pointer', fontSize:12, color: i===suggestIdx ? primary : '#374151', background: i===suggestIdx ? primary+'12' : 'transparent', borderLeft: i===suggestIdx ? `3px solid ${primary}` : '3px solid transparent', fontFamily:'inherit', fontWeight: i===suggestIdx ? 700 : 400, borderBottom:'1px solid #f3f4f6' }}>
                    {kw}
                  </div>
                ))}
              </div>
            )}
            <button type="button" onClick={openDates} aria-label="Pick a date or period" aria-expanded={dateOpen}
              title={dateSel ? `Date: ${dateSel.label} — click to change` : 'Pick a date or period (as on / from – to)'}
              style={{ width:34, height:34, borderRadius:'50%', flexShrink:0, cursor:'pointer', fontSize:15, lineHeight:1,
                border:`1px solid ${dateSel ? primary : '#e5e7eb'}`, background: dateSel ? `${primary}14` : '#fff' }}>📅</button>
            {SR && (
              <button type="button" onClick={() => { const v = voiceLang === 'ta' ? 'en' : 'ta'; setVoiceLang(v); try { localStorage.setItem('cb_voice_lang', v) } catch { /* ignore */ } }}
                aria-label={voiceLang === 'ta' ? 'Voice language: Tamil — click for English' : 'Voice language: English — click for Tamil'}
                title={voiceLang === 'ta' ? '🎤 தமிழ் — பேசுங்கள் (click for English)' : '🎤 English — click for தமிழ்'}
                style={{ height:34, minWidth:30, padding:'0 6px', borderRadius:17, flexShrink:0, cursor:'pointer', fontSize:12, fontWeight:700, lineHeight:1, fontFamily:'inherit',
                  border:`1px solid ${voiceLang === 'ta' ? primary : '#e5e7eb'}`, background: voiceLang === 'ta' ? `${primary}14` : '#fff', color: voiceLang === 'ta' ? primary : '#6b7280' }}>
                {voiceLang === 'ta' ? 'த' : 'EN'}
              </button>
            )}
            {SR && (
              <button type="button" onClick={toggleVoice} aria-label={listening ? 'Stop listening' : 'Speak your question'} aria-pressed={listening}
                title={listening ? 'Listening… click to stop' : 'Speak your question (voice)'}
                style={{ width:34, height:34, borderRadius:'50%', flexShrink:0, cursor:'pointer', fontSize:15, lineHeight:1,
                  border:`1px solid ${listening ? '#dc2626' : '#e5e7eb'}`, background: listening ? '#fef2f2' : '#fff',
                  animation: listening ? 'cbPulse 1.2s infinite' : 'none' }}>🎤</button>
            )}
            <input ref={inputRef} value={input}
              onChange={e => {
                const v = e.target.value; setInput(v)
                // Show keyword suggestions from selected slot matching typed text
                if (selectedSlot && v.trim()) {
                  const slot = config?.slots.find(s => s.id === selectedSlot)
                  const vl = v.toLowerCase()
                  // All keywords that start with typed text (include exact match)
                  // Match: keyword starts with OR contains typed text
                  // sub-query keywords first ("party wise", "today" …) — what you type after picking the slot
                  const subKws = (slot?.subs || []).flatMap(x => x.keywords || [])
                  const kws = [...new Set([...subKws, ...(slot?.keywords || [])])].filter(k => k.toLowerCase().includes(vl))
                  // Also include hint/label if it matches
                  const extra: string[] = []
                  if (slot?.hint && slot.hint.toLowerCase().includes(vl) && !kws.includes(slot.hint)) extra.push(slot.hint)
                  setSuggest([...kws, ...extra]); setSuggestIdx(0)
                } else if (selectedSlot && !v.trim()) {
                  const slot2 = config?.slots.find(s => s.id === selectedSlot)
                  // one keyword per sub query, then the slot's own keywords
                  const allKws = [...new Set([...(slot2?.subs || []).map(x => x.keywords?.[0]).filter((k): k is string => !!k), ...(slot2?.keywords || [])])]
                  if (slot2?.hint && !allKws.includes(slot2.hint)) allKws.unshift(slot2.hint)
                  setSuggest(allKws); setSuggestIdx(0)
                } else { setSuggest([]) }
              }}
              onKeyDown={e => {
                // asked-value suggestions: ↑/↓ to move, Enter sends the highlighted one (or the typed text), Esc hides
                if (pending && valSug.length > 0) {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setValIdx(i => Math.min(i + 1, valSug.length - 1)); return }
                  if (e.key === 'ArrowUp')   { e.preventDefault(); setValIdx(i => Math.max(i - 1, 0)); return }
                  if (e.key === 'Escape')    { setValSug([]); setValIdx(-1); return }
                  if (e.key === 'Enter' && !e.shiftKey && valIdx >= 0) { e.preventDefault(); const v = valSug[valIdx].value; setValSug([]); send(v); return }
                }
                if (suggest.length > 0) {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setSuggestIdx(i => Math.min(i + 1, suggest.length - 1)); return }
                  if (e.key === 'ArrowUp')   { e.preventDefault(); setSuggestIdx(i => Math.max(i - 1, 0)); return }
                  if (e.key === 'Tab' || e.key === 'ArrowRight') { e.preventDefault(); setInput(suggest[suggestIdx]); setSuggest([]); setSuggestIdx(0); return }
                  if (e.key === 'Escape') { setSuggest([]); setSuggestIdx(0); return }
                }
                // Ctrl + Enter → open the last answer's report (same as "open report")
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); openCommand('open report'); return }
                // ↑ / ↓ → earlier questions (like a terminal); typing replaces them
                if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && hist.current.length && (input === '' || histIdx.current >= 0)) {
                  e.preventDefault()
                  const n = hist.current.length
                  histIdx.current = e.key === 'ArrowUp' ? Math.min(histIdx.current + 1, n - 1) : histIdx.current - 1
                  setInput(histIdx.current >= 0 ? hist.current[n - 1 - histIdx.current] : '')
                  return
                }
                if (e.key === 'Escape' && !pending) { e.preventDefault(); onClose(); return }   // Esc closes the chatbot
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  if (suggest.length > 0) { setInput(suggest[suggestIdx]); setSuggest([]); setSuggestIdx(0) }
                  else { send() }
                }
              }}
              onFocus={e => e.currentTarget.style.borderColor = primary}
              onBlur={e => { e.currentTarget.style.borderColor = selectedSlot ? primary : '#e5e7eb'; setTimeout(() => setSuggest([]), 150) }}
              placeholder={pending ? `${pending.slotLabel} › ${pending.label} — type a name or code…`
                : selectedSlot ? `${config?.slots.find(s=>s.id===selectedSlot)?.hint || 'Selected'} — type search keyword…` : 'Type a keyword or question…'}
              disabled={busy}
              style={{ flex:1, padding:'8px 12px', border:`1px solid ${selectedSlot ? primary : '#e5e7eb'}`, borderRadius:20, fontSize:12, outline:'none', fontFamily:'inherit', background: selectedSlot ? '#f0f4ff' : '#fff', transition:'all .15s' }}
            />
            <button onClick={() => send()} disabled={!input.trim() || busy} className="cb-send-btn" style={{
              width:34, height:34, borderRadius:'50%', border:'none',
              background: input.trim() && !busy ? primary : '#e5e7eb',
              color:'#fff', cursor: input.trim() && !busy ? 'pointer' : 'default',
              display:'flex', alignItems:'center', justifyContent:'center',
              flexShrink:0, transition:'background .15s',
            }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>
              </svg>
            </button>
          </div>
        </div>
      )}
    </>
  )
}