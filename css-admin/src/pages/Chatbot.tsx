import { useState, useEffect } from 'react'
import toast from 'react-hot-toast'
import { getAppList, getAppUsers, getAppUserGroups } from '../api'
import api from '../api/client'
import { Btn, PageHeader, Card } from '../components/ui'

interface App { lable: string; schema: string; dbtype?: string }

interface ChatSlot {
  id:          string
  label:       string    // display name e.g. "Stock Balance"
  keywords:    string[]  // trigger words
  sql:         string    // SELECT query with :param placeholders
  hint:        string    // suggestion chip label
  msgTemplate: string    // e.g. "Hello {username}, your Total Sale Count is {Total Sale Count}"
  linkPage?:   string    // report / screen opened by the answer's button (css-app tab)
  linkType?:   'report' | 'screen'
  linkLabel?:  string    // button text, default "Open report" / "Open screen"
  subs?:       ChatSub[] // picked by the words after the slot keyword
  insight?:    ChatInsight
  mode?:       '' | 'direct' | 'guided'   // '' = bot's Answer Mode
  guideText?:  string    // question shown above the option buttons
  mainLabel?:  string    // button for the slot's own SQL (default "Summary")
  chart?:      ChatChart
  access?:     SlotAccess
  drill?:      ChatDrill
  linkParams?: Record<string, string>   // report params for Open report ({to} {from} {rest} {col:X})
  alert?:      ChatAlert
  summary?:    ChatSummary
}

/** css-app alert badge: the row count of this query today, e.g. "Overdue Bills 8" (0 rows = no alert) */
interface ChatAlert { enabled: boolean; label?: string; level?: 'warn' | 'info' }

/** "today summary" in css-app: this query's row count + amount totals (today = from date also today) */
interface ChatSummary { enabled: boolean; label?: string; today?: boolean }

/** row click in a table answer → run another query with a column value of that row */
interface ChatDrill { to?: string; slot?: string; column?: string }   // to: '__main__' or sub id; slot: '' = same slot

/** who may use a slot in css-app — all lists empty = every user of the app */
interface SlotAccess { users?: string[]; groups?: string[]; roles?: string[] }

/** default view of a table answer in css-app (the user can still switch) */
interface ChatChart {
  type?: 'table' | 'bar' | 'line' | 'pie'
  x?:    string          // category column (blank = first text column)
  y?:    string[]        // value columns (blank = all number columns except days / codes / rates)
}

/** "✨ AI Insight" button under the answer in css-app: the server re-runs the query and asks Claude */
interface ChatInsight {
  enabled: boolean
  prompt?: string        // optional focus, e.g. "highlight overdue parties"
}

interface ChatSub {
  id:          string
  label:       string
  keywords:    string[]
  sql:         string
  msgTemplate?: string
  fallback?:   boolean   // takes any other text (party name / code) as :rest
  askText?:    string    // guided mode: what to ask when this option is clicked (it needs text)
  needsText?:  boolean   // guided mode: ask for a name / code before running (like Other text, but only when picked)
  suggestSql?: string    // suggestions while typing that text: :rest = typed text; col 1 = value, col 2 = label
  linkPage?:   string
  linkType?:   'report' | 'screen'
  linkLabel?:  string
  insight?:    ChatInsight
  chart?:      ChatChart
  drill?:      ChatDrill
  linkParams?: Record<string, string>
  alert?:      ChatAlert
  summary?:    ChatSummary
}

interface ChatbotConfig {
  enabled:    boolean
  botName:    string
  welcome:    string
  noMatchMsg: string
  slots:      ChatSlot[]
  /** direct: answer at once · guided: the slot keyword alone ("payable") replies with option buttons */
  mode?:      'direct' | 'guided'
  /** "load …" command in css-app: finds a record to open in its screen (columns screen, recid, label) */
  recordLookup?: { sql?: string }
  /** Tamil voice: extra Tamil → English words (merged before the built-in list) */
  tamilWords?: { ta: string; en: string }[]
}

const DEFAULT_CONFIG: ChatbotConfig = {
  enabled:    false,
  botName:    'CSS Assistant',
  welcome:    'Hi! I can help you query data. Type a keyword below.',
  noMatchMsg: 'Sorry, I did not understand that. Try one of the suggestions.',
  slots:      [],
}

const uid = () => Math.random().toString(36).slice(2, 9)

const inp: React.CSSProperties = {
  width: '100%', padding: '8px 12px', borderRadius: 8,
  border: '1px solid var(--border)', background: 'var(--bg3)',
  color: 'var(--text)', fontSize: 13, fontFamily: 'var(--font-body, inherit)', outline: 'none',
}
const lbl: React.CSSProperties = {
  display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text2)', marginBottom: 5,
}
const textarea: React.CSSProperties = {
  ...inp, resize: 'vertical', minHeight: 80, lineHeight: 1.5,
  fontFamily: "'JetBrains Mono', monospace", fontSize: 12,
}

function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div onClick={() => onChange(!value)} style={{
      width: 44, height: 24, borderRadius: 12, cursor: 'pointer', flexShrink: 0,
      background: value ? 'var(--accent)' : 'var(--border)', position: 'relative', transition: 'background .2s',
    }}>
      <div style={{
        position: 'absolute', top: 2, left: value ? 22 : 2, width: 20, height: 20,
        borderRadius: '50%', background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.3)', transition: 'left .2s',
      }} />
    </div>
  )
}


// one list of names picked from options (chips + "+ Add" select); free text for names not in the list
function PickList({ label, value, options, onChange, placeholder }: {
  label: string; value: string[]; options: string[]; onChange: (v: string[]) => void; placeholder: string
}) {
  const [txt, setTxt] = useState('')
  const left = options.filter(o => !value.some(v => v.toLowerCase() === o.toLowerCase()))
  const add = (v: string) => { const t = v.trim(); if (t && !value.some(x => x.toLowerCase() === t.toLowerCase())) onChange([...value, t]) }
  return (
    <div>
      <label style={lbl}>{label}</label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center', minHeight: 36, padding: 5, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg3)' }}>
        {value.map(v => (
          <span key={v} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, padding: '2px 4px 2px 8px', borderRadius: 10, background: 'rgba(7,71,189,.12)', color: 'var(--accent)' }}>
            {v}
            <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter(x => x !== v))}
              style={{ border: 'none', background: 'none', color: 'inherit', cursor: 'pointer', fontSize: 11, padding: '0 2px' }}>✕</button>
          </span>
        ))}
        {left.length > 0 && (
          <select value="" onChange={e => { add(e.target.value) }} aria-label={`Add ${label}`}
            style={{ fontSize: 11, padding: '2px 4px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg2, #fff)', color: 'var(--text)', width: 'auto' }}>
            <option value="">+ Add</option>
            {left.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        )}
        <input value={txt} onChange={e => setTxt(e.target.value)} placeholder={placeholder}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(txt); setTxt('') } }}
          onBlur={() => { if (txt.trim()) { add(txt); setTxt('') } }}
          style={{ flex: 1, minWidth: 90, border: 'none', outline: 'none', background: 'transparent', fontSize: 12, color: 'var(--text)' }} />
      </div>
    </div>
  )
}

// Slot access: users / user groups / user roles of the app (all empty = everyone)
function AccessEditor({ value, onChange, users, groups, roles }: {
  value?: SlotAccess; onChange: (v: SlotAccess) => void; users: string[]; groups: string[]; roles: string[]
}) {
  const v = value || {}
  const open = !(v.users?.length || v.groups?.length || v.roles?.length)
  return (
    <div style={{ marginTop: 16, padding: 10, border: '1px dashed var(--border)', borderRadius: 8 }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', marginBottom: 2 }}>🔒 Slot access</div>
      <div style={{ fontSize: 11, color: open ? 'var(--success, #16a34a)' : 'var(--text3)', marginBottom: 8 }}>
        {open ? 'Everyone in this application can use this slot. Add users, groups or roles to limit it.'
              : 'Only the users below — or anyone in a listed group or role — see and can use this slot in css-app.'}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
        <PickList label="Users" value={v.users || []} options={users} onChange={x => onChange({ ...v, users: x })} placeholder="username" />
        <PickList label="User Groups" value={v.groups || []} options={groups} onChange={x => onChange({ ...v, groups: x })} placeholder="group" />
        <PickList label="User Roles" value={v.roles || []} options={roles} onChange={x => onChange({ ...v, roles: x })} placeholder="role" />
      </div>
    </div>
  )
}

// 🔔 Alert badge switch (slot / sub query): its row count today shows on the chatbot icon in css-app
function AlertEditor({ value, onChange }: { value?: ChatAlert; onChange: (v: ChatAlert) => void }) {
  const on = !!value?.enabled
  return (
    <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      <Toggle value={on} onChange={v => onChange({ ...(value || { enabled: false }), enabled: v })} />
      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>🔔 Show in alert badge</span>
      {on && (
        <>
          <input value={value?.label || ''} onChange={e => onChange({ ...value!, label: e.target.value })} style={{ ...inp, width: 200, padding: '5px 9px', fontSize: 12 }}
            placeholder="label, e.g. Payable overdue" />
          <select value={value?.level || 'warn'} onChange={e => onChange({ ...value!, level: e.target.value as 'warn' | 'info' })} style={{ ...inp, width: 'auto', padding: '5px 9px', fontSize: 12 }}>
            <option value="warn">Warning (red)</option>
            <option value="info">Info (blue)</option>
          </select>
        </>
      )}
      <span style={{ fontSize: 11, color: 'var(--text3)', flexBasis: '100%' }}>
        When the chatbot loads, this query runs for today and its row count shows on the chatbot icon and as a chip (click = the answer). 0 rows = no alert.
      </span>
    </div>
  )
}

// 📋 Daily summary switch (slot / sub query): its count + totals are a line of "today summary" in css-app
function SummaryEditor({ value, onChange }: { value?: ChatSummary; onChange: (v: ChatSummary) => void }) {
  const on = !!value?.enabled
  return (
    <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      <Toggle value={on} onChange={v => onChange({ ...(value || { enabled: false }), enabled: v })} />
      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>📋 Show in daily summary</span>
      {on && (
        <>
          <input value={value?.label || ''} onChange={e => onChange({ ...value!, label: e.target.value })} style={{ ...inp, width: 200, padding: '5px 9px', fontSize: 12 }}
            placeholder="label, e.g. Today receipts" />
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--text2)' }}>
            <input type="checkbox" checked={!!value?.today} onChange={e => onChange({ ...value!, today: e.target.checked })} /> Today only (:from_date = today)
          </label>
        </>
      )}
      <span style={{ fontSize: 11, color: 'var(--text3)', flexBasis: '100%' }}>
        "today summary" / "இன்றைய சுருக்கம்" in css-app runs every query marked here and shows one line each: row count + totals of its amount columns (click = the answer, 🔊 reads it).
      </span>
    </div>
  )
}

// ✍ Tamil → English words for voice / typed Tamil (the built-in list stays; these are tried first)
function TamilWordsEditor({ value, onChange }: { value?: { ta: string; en: string }[]; onChange: (v: { ta: string; en: string }[]) => void }) {
  const rows = value || []
  const set = (i: number, k: 'ta' | 'en', v: string) => onChange(rows.map((r, j) => j === i ? { ...r, [k]: v } : r))
  return (
    <div style={{ marginTop: 16 }}>
      <label style={lbl}>Tamil words <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional — Tamil voice / typing in css-app)</span></label>
      {rows.map((r, i) => (
        <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 6, alignItems: 'center' }}>
          <input value={r.ta} onChange={e => set(i, 'ta', e.target.value)} placeholder="Tamil, e.g. வரவு" style={{ ...inp, width: 200, padding: '5px 9px', fontSize: 12 }} />
          <span style={{ color: 'var(--text3)' }}>→</span>
          <input value={r.en} onChange={e => set(i, 'en', e.target.value)} placeholder="English, e.g. receipt" style={{ ...inp, width: 200, padding: '5px 9px', fontSize: 12 }} />
          <button type="button" onClick={() => onChange(rows.filter((_, j) => j !== i))} title="Remove word"
            style={{ border: 'none', background: 'none', color: 'var(--text3)', cursor: 'pointer', fontSize: 14 }}>✕</button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...rows, { ta: '', en: '' }])}
        style={{ padding: '5px 12px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg2, #fff)', color: 'var(--text)', cursor: 'pointer' }}>+ Add word</button>
      <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4, lineHeight: 1.5 }}>
        When the user speaks or types Tamil (த), each Tamil word here is replaced by its English word before matching — e.g. your party / screen names or
        words the built-in list does not know. A longer phrase can be one row (இன்றைய வரவு → today receipt).
      </div>
    </div>
  )
}

// 📊 Usage of the chatbot (csschatbotlog): totals, no-match questions, most used options, users, recent questions
function UsagePanel({ app, tamilWords, onAddTamil }: { app: string; tamilWords?: { ta: string; en: string }[]; onAddTamil: (ta: string, en: string) => void }) {
  const [days, setDays] = useState(30)
  const [taEn, setTaEn] = useState<Record<string, string>>({})     // English typed for each unknown Tamil word
  const [data, setData] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const load = (d = days) => {
    setBusy(true)
    api.get(`/api/chatbot/${app}/usage`, { params: { days: d } })
      .then(({ data }) => setData(data?.status ? data : { error: data?.message || 'Could not load usage' }))
      .catch(e => setData({ error: e?.response?.data?.message || 'Could not load usage' }))
      .finally(() => setBusy(false))
  }
  useEffect(() => { load() }, [app])
  const when = (v: any) => { const d = new Date(v); return isNaN(+d) ? '' : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) }
  const M: Record<string, [string, string]> = { T: ['answered', '#16a34a'], F: ['no match', '#dc2626'], G: ['options', '#2563eb'], E: ['error', '#b45309'] }
  const box: React.CSSProperties = { border: '1px solid var(--border)', borderRadius: 8, overflow: 'auto', maxHeight: 260 }
  const th: React.CSSProperties = { position: 'sticky', top: 0, background: 'var(--bg3)', padding: '5px 8px', textAlign: 'left', fontSize: 11, whiteSpace: 'nowrap', borderBottom: '1px solid var(--border)' }
  const td: React.CSSProperties = { padding: '4px 8px', fontSize: 11, borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }
  const t = data?.totals || {}
  return (
    <Card style={{ padding: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ fontWeight: 700, fontSize: 14 }}>📊 Chatbot usage — {app}</div>
        <select value={days} onChange={e => { const d = +e.target.value; setDays(d); load(d) }} style={{ ...inp, width: 'auto', padding: '4px 8px', fontSize: 12 }}>
          {[7, 30, 90].map(d => <option key={d} value={d}>Last {d} days</option>)}
        </select>
        <Btn variant="ghost" size="sm" onClick={() => load()} loading={busy}>↻ Refresh</Btn>
      </div>
      {data?.error && <div style={{ color: 'var(--danger, #dc2626)', fontSize: 12 }}>{data.error}</div>}
      {data && !data.error && (
        <>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
            {[['Questions', t.total], ['Answered', t.answered], ['No match', t.nomatch], ['Errors', t.errors], ['Users', t.users]].map(([l, v]) => (
              <div key={l as string} style={{ flex: '1 1 110px', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px' }}>
                <div style={{ fontSize: 11, color: 'var(--text3)' }}>{l}</div>
                <div style={{ fontSize: 20, fontWeight: 700 }}>{Number(v || 0)}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>❓ No-match questions <span style={{ fontWeight: 400, color: 'var(--text3)' }}>— add these words as slot / sub keywords</span></div>
              <div style={box}><table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={th}>Question</th><th style={{ ...th, textAlign: 'right' }}>Times</th><th style={th}>Last</th></tr></thead>
                <tbody>{(data.nomatch || []).map((r: any, i: number) => <tr key={i}><td style={td}>{r.question}</td><td style={{ ...td, textAlign: 'right' }}>{r.times}</td><td style={td}>{when(r.last)}</td></tr>)}
                  {!data.nomatch?.length && <tr><td style={td} colSpan={3}>None — every question found a slot.</td></tr>}</tbody>
              </table></div>
            </div>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>⭐ Most used</div>
              <div style={box}><table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={th}>Slot</th><th style={th}>Option</th><th style={{ ...th, textAlign: 'right' }}>Times</th><th style={{ ...th, textAlign: 'right' }}>Avg ms</th></tr></thead>
                <tbody>{(data.slots || []).map((r: any, i: number) => <tr key={i}><td style={td}>{r.slot}</td><td style={td}>{r.sub || '—'}</td><td style={{ ...td, textAlign: 'right' }}>{r.times}</td><td style={{ ...td, textAlign: 'right' }}>{r.avgms}</td></tr>)}</tbody>
              </table></div>
            </div>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>👤 Users</div>
              <div style={box}><table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={th}>User</th><th style={{ ...th, textAlign: 'right' }}>Questions</th><th style={th}>Last</th></tr></thead>
                <tbody>{(data.users || []).map((r: any, i: number) => <tr key={i}><td style={td}>{r.username}</td><td style={{ ...td, textAlign: 'right' }}>{r.times}</td><td style={td}>{when(r.last)}</td></tr>)}</tbody>
              </table></div>
            </div>
          </div>
          {(() => {
            // Tamil words of not-understood questions that no list knew — less the ones added here (saved or not yet)
            const have = new Set((tamilWords || []).map(w => String(w.ta || '').trim()).filter(Boolean))
            const list = (data.tamilUnknown || []).filter((w: any) => !have.has(w.ta))
            return (
              <div style={{ marginTop: 14 }}>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>த Unknown Tamil words <span style={{ fontWeight: 400, color: 'var(--text3)' }}>— from Tamil questions with no match; type the English word and add it (then Save)</span></div>
                <div style={{ ...box, maxHeight: 240 }}><table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead><tr><th style={th}>Tamil word</th><th style={th}>Read as</th><th style={{ ...th, textAlign: 'right' }}>Times</th><th style={th}>Last</th><th style={th}>English word</th><th style={th}></th></tr></thead>
                  <tbody>{list.map((w: any) => {
                    const en = taEn[w.ta] ?? ''
                    const add = () => { if (!en.trim()) return; onAddTamil(w.ta, en.trim()); setTaEn(p => { const n = { ...p }; delete n[w.ta]; return n }) }
                    return <tr key={w.ta}>
                      <td style={{ ...td, fontSize: 13 }}>{w.ta}</td><td style={{ ...td, color: 'var(--text3)' }}>{w.latin}</td>
                      <td style={{ ...td, textAlign: 'right' }}>{w.times}</td><td style={td}>{when(w.last)}</td>
                      <td style={td}><input value={en} onChange={e => setTaEn(p => ({ ...p, [w.ta]: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') add() }}
                        placeholder="e.g. receipt" aria-label={`English word for ${w.ta}`} style={{ ...inp, width: 150, padding: '3px 7px', fontSize: 11 }} /></td>
                      <td style={td}><Btn size="sm" variant="ghost" onClick={add} disabled={!en.trim()}>+ Add to Tamil words</Btn></td>
                    </tr>
                  })}
                    {!list.length && <tr><td style={td} colSpan={6}>None — every Tamil word in unanswered questions is known.</td></tr>}</tbody>
                </table></div>
              </div>
            )
          })()}
          <div style={{ fontSize: 12, fontWeight: 600, margin: '14px 0 4px' }}>🕑 Recent questions</div>
          <div style={{ ...box, maxHeight: 320 }}><table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['When', 'User', 'Question', 'Slot', 'Option', 'Result', 'Rows', 'ms', 'Period'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
            <tbody>{(data.recent || []).map((r: any, i: number) => {
              const m = M[String(r.matched || '').trim()] || [r.matched, 'inherit']
              return <tr key={i} title={r.note || ''}>
                <td style={td}>{when(r.createdon)}</td><td style={td}>{r.username}</td><td style={{ ...td, whiteSpace: 'normal', minWidth: 160 }}>{r.question}</td>
                <td style={td}>{r.slot}</td><td style={td}>{r.sub}</td><td style={{ ...td, color: m[1], fontWeight: 600 }}>{m[0]}</td>
                <td style={{ ...td, textAlign: 'right' }}>{r.rowcnt}</td><td style={{ ...td, textAlign: 'right' }}>{r.ms}</td><td style={td}>{r.period}</td>
              </tr>
            })}{!data.recent?.length && <tr><td style={td} colSpan={9}>No questions yet in this period.</td></tr>}</tbody>
          </table></div>
        </>
      )}
    </Card>
  )
}

// sample values for ▶ Test (shared by every Test panel, remembered in this browser)
type TestVals = { login_company: string; login_branch: string; from_date: string; to_date: string; rest: string }
const TEST_KEY = 'cssadmin_chatbot_test'
const loadTestVals = (): TestVals => {
  try { return { login_company: '', login_branch: '', from_date: '', to_date: '', rest: '', ...JSON.parse(localStorage.getItem(TEST_KEY) || '{}') } }
  catch { return { login_company: '', login_branch: '', from_date: '', to_date: '', rest: '' } }
}

// 📋 Test summary: runs every query marked "Show in daily summary" (in the config being edited — no need to save first) with
// the app values css-app would send, and shows each line's row count, totals, yesterday's figures, time and any SQL error
const EXTRA_KEY = 'cssadmin_chatbot_summary_vals'
function SummaryTestPanel({ app, config, vals, setVals }: { app: string; config: ChatbotConfig; vals: TestVals; setVals: (v: TestVals) => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [extra, setExtra] = useState<string>(() => { try { return localStorage.getItem(EXTRA_KEY) || 'company=\nfinyear=' } catch { return '' } })
  const [res, setRes] = useState<{ items?: any[]; message?: string } | null>(null)
  const marked = (config.slots || []).reduce((n, s) => n + [s, ...(s.subs || [])].filter((x: any) => x?.summary?.enabled).length, 0)
  const setV = (k: keyof TestVals, v: string) => { const n = { ...vals, [k]: v }; setVals(n); try { localStorage.setItem(TEST_KEY, JSON.stringify(n)) } catch { /* ignore */ } }
  const run = async () => {
    setBusy(true); setRes(null)
    try { localStorage.setItem(EXTRA_KEY, extra) } catch { /* ignore */ }
    // "name=value" per line → app values (company, finyear, …); login company / branch from the boxes
    const params: Record<string, string> = { login_company: vals.login_company, login_branch: vals.login_branch }
    for (const line of extra.split(/\r?\n/)) {
      const m = /^\s*:?([A-Za-z_][\w]*)\s*=\s*(.*?)\s*$/.exec(line)
      if (m && m[2] !== '') params[m[1]] = m[2]
    }
    try {
      const { data } = await api.post(`/api/chatbot/${app}/summary`, { test: true, compare: true, config, params })
      setRes(data?.status ? { items: data.items || [] } : { message: data?.message || 'Test failed' })
    } catch (e: any) { setRes({ message: e?.response?.data?.message || e?.message || 'Test failed' }) }
    finally { setBusy(false) }
  }
  const fmt = (x: any) => Number(x).toLocaleString('en-IN', { maximumFractionDigits: 2 })
  const tot = (o?: Record<string, number>) => Object.entries(o || {}).map(([k, v]) => `${k} ${fmt(v)}`).join(' · ')
  const th: React.CSSProperties = { position: 'sticky', top: 0, background: 'var(--bg2, #f3f4f6)', padding: '5px 8px', textAlign: 'left', fontSize: 11, whiteSpace: 'nowrap', borderBottom: '1px solid var(--border)' }
  const td: React.CSSProperties = { padding: '4px 8px', fontSize: 11, borderBottom: '1px solid var(--border)', verticalAlign: 'top' }
  return (
    <div style={{ marginTop: 16 }}>
      <Btn variant="ghost" size="sm" onClick={() => setOpen(o => !o)}>{open ? '▾' : '▶'} 📋 Test summary <span style={{ color: 'var(--text3)', fontWeight: 400 }}>({marked} quer{marked === 1 ? 'y' : 'ies'} marked)</span></Btn>
      {open && (
        <div style={{ marginTop: 8, padding: 10, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg3)' }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--text3)', flex: '1 1 150px' }}>:login_company
              <input value={vals.login_company} onChange={e => setV('login_company', e.target.value)} placeholder="company name" style={{ ...inp, padding: '6px 9px', fontSize: 12 }} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--text3)', flex: '1 1 150px' }}>:login_branch
              <input value={vals.login_branch} onChange={e => setV('login_branch', e.target.value)} placeholder="branch name" style={{ ...inp, padding: '6px 9px', fontSize: 12 }} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--text3)', flex: '2 1 220px' }}>Other app values (name=value, one per line)
              <textarea value={extra} onChange={e => setExtra(e.target.value)} spellCheck={false} rows={3}
                placeholder={'company=1\nfinyear=2026-2027'} style={{ ...inp, padding: '6px 9px', fontSize: 12, fontFamily: 'monospace', resize: 'vertical' }} />
            </label>
            <Btn size="sm" onClick={run} loading={busy} disabled={!marked}>Run summary</Btn>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 6 }}>
            Uses the settings on this page (unsaved changes too). :to_date = today; :from_date = today for "Today only" queries, else blank. Yesterday runs the same with yesterday's date.
          </div>
          {res?.message && <div style={{ marginTop: 8, fontSize: 12, color: 'var(--danger, #dc2626)', whiteSpace: 'pre-wrap' }}>✕ {res.message}</div>}
          {res?.items && (
            res.items.length === 0
              ? <div style={{ marginTop: 8, fontSize: 12 }}>No query is marked "📋 Show in daily summary".</div>
              : <div style={{ marginTop: 8, overflow: 'auto', maxHeight: 300, border: '1px solid var(--border)', borderRadius: 6 }}>
                <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                  <thead><tr>{['Line', 'Today only', 'Rows', 'Totals', 'Yesterday rows', 'Yesterday totals', 'ms', 'Error'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
                  <tbody>{res.items.map((it: any, i: number) => (
                    <tr key={i}>
                      <td style={{ ...td, fontWeight: 600 }}>{it.label}</td><td style={td}>{it.today ? 'Yes' : ''}</td>
                      <td style={{ ...td, textAlign: 'right' }}>{it.error ? '—' : it.count}</td><td style={td}>{it.error ? '' : tot(it.totals)}</td>
                      <td style={{ ...td, textAlign: 'right' }}>{it.prevCount ?? ''}</td><td style={td}>{tot(it.prevTotals)}</td>
                      <td style={{ ...td, textAlign: 'right' }}>{it.ms ?? ''}</td>
                      <td style={{ ...td, color: 'var(--danger, #dc2626)', whiteSpace: 'pre-wrap', minWidth: 160 }}>{it.error || ''}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
          )}
        </div>
      )}
    </div>
  )
}

// ▶ Test a slot / sub query SQL on the server with sample values; shows the first 20 rows or the SQL error
function TestPanel({ app, sql, vals, setVals }: { app: string; sql: string; vals: TestVals; setVals: (v: TestVals) => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<{ ok: boolean; rows?: any[]; rowCount?: number; ms?: number; message?: string; params?: string[] } | null>(null)
  const run = async () => {
    setBusy(true); setRes(null)
    try {
      const { data } = await api.post(`/api/chatbot/${app}/test`, { sql, params: vals })
      setRes(data?.status ? { ok: true, rows: data.rows, rowCount: data.rowCount, ms: data.ms, params: data.params } : { ok: false, message: data?.message || 'Test failed' })
    } catch (e: any) { setRes({ ok: false, message: e?.response?.data?.message || e?.message || 'Test failed' }) }
    finally { setBusy(false) }
  }
  const set = (k: keyof TestVals, v: string) => { const n = { ...vals, [k]: v }; setVals(n); try { localStorage.setItem(TEST_KEY, JSON.stringify(n)) } catch { /* ignore */ } }
  const cols = res?.rows?.length ? Object.keys(res.rows[0]) : []
  const f = (k: keyof TestVals, label: string, type = 'text', ph = '') => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--text3)', flex: '1 1 130px' }}>{label}
      <input type={type} value={vals[k]} onChange={e => set(k, e.target.value)} placeholder={ph} style={{ ...inp, padding: '6px 9px', fontSize: 12 }} />
    </label>
  )
  return (
    <div style={{ marginTop: 6 }}>
      <Btn variant="ghost" size="sm" onClick={() => setOpen(o => !o)}>{open ? '▾ Test' : '▶ Test'}</Btn>
      {open && (
        <div style={{ marginTop: 8, padding: 10, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg3)' }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            {f('login_company', ':login_company', 'text', 'company name')}
            {f('login_branch', ':login_branch', 'text', 'branch name')}
            {f('from_date', ':from_date', 'date')}
            {f('to_date', ':to_date (blank = today)', 'date')}
            {f('rest', ':rest (typed text)', 'text', 'party / ledger …')}
            <Btn size="sm" onClick={run} loading={busy} disabled={!sql.trim()}>Run</Btn>
          </div>
          {res && !res.ok && <div style={{ marginTop: 8, fontSize: 12, color: 'var(--danger, #dc2626)', whiteSpace: 'pre-wrap' }}>✕ {res.message}</div>}
          {res?.ok && (
            <div style={{ marginTop: 8 }}>
              <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 4 }}>
                ✓ {res.rowCount} row{res.rowCount === 1 ? '' : 's'} in {res.ms} ms{(res.rowCount || 0) > 20 ? ' — first 20 shown' : ''}
                {res.params?.length ? ` · params used: ${res.params.map(p => ':' + p).join(', ')}` : ''}
              </div>
              {cols.length > 0 && (
                <div style={{ overflow: 'auto', maxHeight: 260, border: '1px solid var(--border)', borderRadius: 6 }}>
                  <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 11 }}>
                    <thead><tr>{cols.map(c => <th key={c} style={{ position: 'sticky', top: 0, background: 'var(--bg2, #f3f4f6)', padding: '5px 8px', textAlign: 'left', whiteSpace: 'nowrap', borderBottom: '1px solid var(--border)' }}>{c}</th>)}</tr></thead>
                    <tbody>{res.rows!.map((r, i) => (
                      <tr key={i}>{cols.map(c => <td key={c} style={{ padding: '4px 8px', whiteSpace: 'nowrap', borderBottom: '1px solid var(--border)' }}>{String(r[c] ?? '')}</td>)}</tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// Report parameters for "Open report": one "param = value" per line; tokens filled from the chat answer
function LinkParamsEditor({ value, onChange }: { value?: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const [raw, setRaw] = useState(Object.entries(value || {}).map(([k, v]) => `${k} = ${v}`).join('\n'))
  return (
    <div style={{ marginTop: 8 }}>
      <label style={lbl}>Report parameters <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional — filled into the opened report)</span></label>
      <textarea value={raw} spellCheck={false}
        onChange={e => {
          setRaw(e.target.value)
          const o: Record<string, string> = {}
          for (const line of e.target.value.split('\n')) { const i = line.indexOf('='); if (i > 0) { const k = line.slice(0, i).trim(); if (k) o[k] = line.slice(i + 1).trim() } }
          onChange(o)
        }}
        style={{ ...textarea, minHeight: 56 }} placeholder={'asondate = {to}\npledger = {col:Party|ALL}'} />
      <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4, lineHeight: 1.6 }}>
        One <code>param = value</code> per line, param = the report's parameter name. Tokens: <code>{'{to}'}</code> as-on / to date,
        <code>{' {from}'}</code> from date, <code>{' {rest}'}</code> typed text, <code>{' {col:Party}'}</code> a column when every row has the same value;
        <code>{' {x|ALL}'}</code> = fallback. Empty values are left out (report default). The report then runs straight away.
      </div>
    </div>
  )
}

// Row drill-down: clicking a row of this answer runs another query with one of the row's values
function DrillEditor({ value, onChange, slots, slotId }: { value?: ChatDrill; onChange: (v: ChatDrill) => void; slots: ChatSlot[]; slotId: string }) {
  const v = value || {}
  const target = slots.find(s => s.id === (v.slot || slotId))
  return (
    <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
      <div>
        <label style={lbl}>↳ Row click opens</label>
        <select value={v.to || ''} onChange={e => onChange({ ...v, to: e.target.value })} style={inp}>
          <option value="">— nothing —</option>
          {target?.sql && <option value="__main__">{target.label} › {target.mainLabel || 'Summary'}</option>}
          {(target?.subs || []).map(x => <option key={x.id} value={x.id}>{target!.label} › {x.label}</option>)}
        </select>
      </div>
      {v.to && (
        <>
          <div>
            <label style={lbl}>From slot</label>
            <select value={v.slot || ''} onChange={e => onChange({ ...v, slot: e.target.value, to: '' })} style={inp}>
              <option value="">This slot</option>
              {slots.filter(s => s.id !== slotId).map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </div>
          <div>
            <label style={lbl}>Value column</label>
            <input value={v.column || ''} onChange={e => onChange({ ...v, column: e.target.value })} style={inp} placeholder="e.g. Party, Ledger" />
          </div>
        </>
      )}
      <div style={{ gridColumn: '1 / -1', fontSize: 11, color: 'var(--text3)', lineHeight: 1.5 }}>
        In css-app a row of this table answer becomes clickable: the chosen query runs with that row's <b>Value column</b> as its text
        (:rest) — e.g. Party Wise → Party Bills with the party name. The answer's date period is kept.
      </div>
    </div>
  )
}

// Default view (table / chart) of a table answer — slot and sub query
function ChartEditor({ value, onChange, note }: { value?: ChatChart; onChange: (v: ChatChart) => void; note?: string }) {
  const t = value?.type || 'table'
  const [yRaw, setYRaw] = useState((value?.y || []).join(', '))
  return (
    <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
      <div>
        <label style={lbl}>📊 Default view</label>
        <select value={t} onChange={e => onChange({ ...(value || {}), type: e.target.value as ChatChart['type'] })} style={inp}>
          <option value="table">Table</option>
          <option value="bar">Bar chart</option>
          <option value="line">Line chart</option>
          <option value="pie">Pie chart</option>
        </select>
      </div>
      {t !== 'table' && (
        <>
          <div>
            <label style={lbl}>X / label column <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional)</span></label>
            <input value={value?.x || ''} onChange={e => onChange({ ...(value || {}), x: e.target.value })} style={inp} placeholder="first text column" />
          </div>
          <div>
            <label style={lbl}>Value columns <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional)</span></label>
            <input value={yRaw} onChange={e => { setYRaw(e.target.value); onChange({ ...(value || {}), y: e.target.value.split(',').map(s => s.trim()).filter(Boolean) }) }}
              style={inp} placeholder="number columns, e.g. Outstanding, Overdue" />
          </div>
        </>
      )}
      <div style={{ gridColumn: '1 / -1', fontSize: 11, color: 'var(--text3)', lineHeight: 1.5 }}>
        How a table answer opens in css-app; users can still switch Table / Bar / Line / Pie. Column names as in the SQL result.
        {note ? ` ${note}` : ''}
      </div>
    </div>
  )
}

// AI Insight switch + optional focus prompt (slot and sub query)
function InsightEditor({ value, onChange, note }: { value?: ChatInsight; onChange: (v: ChatInsight) => void; note?: string }) {
  const on = !!value?.enabled
  return (
    <div style={{ marginTop: 12, padding: 10, border: '1px dashed var(--border)', borderRadius: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <Toggle value={on} onChange={v => onChange({ ...(value || { enabled: false }), enabled: v })} />
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>✨ AI Insight</div>
          <div style={{ fontSize: 11, color: 'var(--text3)' }}>
            Shows an "AI Insight" button under the answer. On click the server re-runs this query and sends the result
            rows to Anthropic (Claude) for 3–5 bullet insights. Needs the Anthropic API key in Licence settings.
          </div>
        </div>
      </div>
      {on && (
        <div style={{ marginTop: 8 }}>
          <label style={lbl}>Focus <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional)</span></label>
          <input value={value?.prompt || ''} onChange={e => onChange({ enabled: true, prompt: e.target.value })} style={inp}
            placeholder="e.g. highlight overdue parties and who to follow up first" />
        </div>
      )}
      {note && <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 6 }}>{note}</div>}
    </div>
  )
}

const DB_ICONS:  Record<string,string> = { postgres:'🐘', oracle:'🔶', mssql:'🪟', mysql:'🐬' }
const DB_LABELS: Record<string,string> = { postgres:'PostgreSQL', oracle:'Oracle', mssql:'SQL Server', mysql:'MySQL' }
const DB_COLORS: Record<string,string> = { postgres:'#1d4ed8', oracle:'#b45309', mssql:'#0f766e', mysql:'#be123c' }
export default function ChatbotPage() {
  const [apps,         setApps]         = useState<App[]>([])
  const [loadingApps,  setLoadingApps]  = useState(true)
  const [selectedApp,  setSelectedApp]  = useState('')
  const [config,       setConfig]       = useState<ChatbotConfig>(DEFAULT_CONFIG)
  const [loading,      setLoading]      = useState(false)
  const [saving,       setSaving]       = useState(false)
  const [editSlotId,   setEditSlotId]   = useState<string | null>(null)
  const [kwInput,      setKwInput]      = useState('')   // raw comma string — only parsed on blur

  useEffect(() => {
    api.get('/api/v3/app/apps')
      .then(({ data }: any) => setApps(data.apps || []))
      .catch(() => toast.error('Could not load applications'))
      .finally(() => setLoadingApps(false))
  }, [])

  const _grouped = apps.reduce((g: Record<string,App[]>, a) => { const dt=a.dbtype||'postgres'; (g[dt]=g[dt]||[]).push(a); return g }, {})
  const _dbtypes  = Object.keys(_grouped)
  const _activeDb = _dbtypes.find(dt => _grouped[dt].some(a => a.lable === selectedApp)) || _dbtypes[0] || 'postgres'

  const selectApp = (app: string) => {
    setSelectedApp(app); setLoading(true); setEditSlotId(null)
    api.get(`/api/chatbot/${app}/config`)
      .then(({ data }) => setConfig(data.config ? { ...DEFAULT_CONFIG, ...data.config } : DEFAULT_CONFIG))
      .catch(() => toast.error('Failed to load chatbot config'))
      .finally(() => setLoading(false))
    // names for Slot access pickers (users, groups, roles of this app)
    setAccessLists({ users: [], groups: [], roles: [] })
    Promise.allSettled([getAppUsers(app), getAppUserGroups(app)]).then(([u, g]) => {
      const users: any[] = u.status === 'fulfilled' ? (u.value.data?.users || []) : []
      const groups: any[] = g.status === 'fulfilled' ? (g.value.data?.groups || []) : []
      const uniq = (a: string[]) => [...new Set(a.map(s => String(s || '').trim()).filter(Boolean))].sort()
      setAccessLists({
        users: uniq(users.map(x => x.username)),
        groups: uniq([...groups.map(x => x.name), ...users.map(x => x.usergroup)]),
        roles: uniq([...users.map(x => x.userrole), ...groups.flatMap(x => String(x.userroles || '').split(','))]),
      })
    })
  }
  const [accessLists, setAccessLists] = useState<{ users: string[]; groups: string[]; roles: string[] }>({ users: [], groups: [], roles: [] })
  const [testVals, setTestVals] = useState<TestVals>(loadTestVals)   // sample values for ▶ Test
  const [showUsage, setShowUsage] = useState(false)

  const save = async () => {
    if (!selectedApp) return
    setSaving(true)
    try {
      const { data } = await api.put(`/api/chatbot/${selectedApp}/config`, config)
      // the server answers HTTP 200 with status:false on DB errors — don't report those as saved
      if (data?.status === false) toast.error(data.message || 'Failed to save')
      else toast.success('Chatbot config saved')
    } catch (e: any) {
      toast.error(e?.response?.data?.message || 'Failed to save')
    } finally { setSaving(false) }
  }

  const setCfg = (patch: Partial<ChatbotConfig>) => setConfig(c => ({ ...c, ...patch }))
  // functional updates: two edits in one tick must not overwrite each other with a stale `config`
  const setSlot = (id: string, patch: Partial<ChatSlot>) =>
    setConfig(c => ({ ...c, slots: c.slots.map(s => s.id === id ? { ...s, ...patch } : s) }))
  const addSlot = () => {
    const ns: ChatSlot = { id: uid(), label: 'New Query', keywords: [], sql: 'SELECT * FROM table_name LIMIT 10', hint: 'Type a keyword', msgTemplate: '' }
    setConfig(c => ({ ...c, slots: [...c.slots, ns] })); setEditSlotId(ns.id)
  }
  const [subKwRaw, setSubKwRaw] = useState<Record<string, string>>({})   // raw keyword text per sub while typing
  const patchSubs = (slotId: string, fn: (subs: ChatSub[]) => ChatSub[]) =>
    setConfig(c => ({ ...c, slots: c.slots.map(s => s.id === slotId ? { ...s, subs: fn(s.subs || []) } : s) }))
  const addSub = (slotId: string) =>
    patchSubs(slotId, subs => [...subs, { id: uid(), label: 'New Sub Query', keywords: [], sql: '', msgTemplate: '' }])
  const setSub = (slotId: string, subId: string, patch: Partial<ChatSub>) =>
    patchSubs(slotId, subs => subs.map(x => x.id === subId ? { ...x, ...patch } : x))
  const deleteSub = (slotId: string, subId: string) => patchSubs(slotId, subs => subs.filter(x => x.id !== subId))
  const moveSub = (slotId: string, subId: string, dir: -1 | 1) => patchSubs(slotId, subs => {
    const i = subs.findIndex(x => x.id === subId), j = i + dir
    if (i < 0 || j < 0 || j >= subs.length) return subs
    const n = [...subs]; [n[i], n[j]] = [n[j], n[i]]; return n
  })
  const moveSlot = (id: string, dir: -1 | 1) => setConfig(c => {
    const i = c.slots.findIndex(s => s.id === id), j = i + dir
    if (i < 0 || j < 0 || j >= c.slots.length) return c
    const n = [...c.slots]; [n[i], n[j]] = [n[j], n[i]]; return { ...c, slots: n }
  })
  // copy a slot with new ids (its own drill-downs that point at its sub queries follow the new ids)
  const duplicateSlot = (id: string) => {
    const src = config.slots.find(s => s.id === id); if (!src) return
    const copy: ChatSlot = JSON.parse(JSON.stringify(src))
    const ids = new Map<string, string>()
    copy.id = uid(); copy.label = `${src.label} (copy)`; copy.keywords = []   // no keywords yet → it can't steal the original's questions
    copy.subs = (copy.subs || []).map(x => { const nid = uid(); ids.set(x.id, nid); return { ...x, id: nid } })
    const fix = (d?: ChatDrill) => d && !d.slot && d.to && ids.has(d.to) ? { ...d, to: ids.get(d.to) } : d
    copy.drill = fix(copy.drill); copy.subs = copy.subs.map(x => ({ ...x, drill: fix(x.drill) }))
    setConfig(c => { const i = c.slots.findIndex(s => s.id === id); const n = [...c.slots]; n.splice(i + 1, 0, copy); return { ...c, slots: n } })
    setEditSlotId(copy.id)
    toast.success('Slot copied — set its keywords, then Save')
  }
  const deleteSlot = (id: string) => { setConfig(c => ({ ...c, slots: c.slots.filter(s => s.id !== id) })); if (editSlotId === id) setEditSlotId(null) }

  const editSlot = config.slots.find(s => s.id === editSlotId)
  // Sync kwInput when selected slot changes
  useEffect(() => {
    setKwInput(editSlot ? editSlot.keywords.join(', ') : '')
  }, [editSlotId])

  return (
    <div className="animate-in">
      <PageHeader
        title="Chatbot Setup"
        subtitle="Configure keyword-driven data queries for app users"
        action={selectedApp ? (
          <div style={{ display: 'flex', gap: 8 }}>
            <Btn variant="ghost" onClick={() => setShowUsage(s => !s)}>{showUsage ? '✕ Usage' : '📊 Usage'}</Btn>
            <Btn onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn>
          </div>
        ) : undefined}
      />

      {/* App selector */}
      <Card style={{ marginBottom: 20, padding: '20px 24px' }}>
        <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 12 }}>
          Select Application
        </div>
        {loadingApps ? (
          <div style={{ color: 'var(--text3)', fontSize: 13 }}>Loading…</div>
        ) : (
          <div>
            {/* DB type tabs */}
            <div style={{ display:'flex', gap:0, borderBottom:'2px solid var(--border)', marginBottom:12 }}>
              {_dbtypes.map(dt => (
                <button key={dt}
                  onClick={() => { const first = _grouped[dt][0]; if (first) selectApp(first.lable) }}
                  style={{ padding:'7px 18px', cursor:'pointer', border:'none', borderBottom:_activeDb===dt?`2px solid ${DB_COLORS[dt]||'#1d4ed8'}`:'2px solid transparent', background:'transparent', fontWeight:700, fontSize:12, marginBottom:-2, color:_activeDb===dt ? DB_COLORS[dt]||'#1d4ed8' : 'var(--text3)', transition:'all .15s', display:'flex', alignItems:'center', gap:6 }}>
                  <span>{DB_ICONS[dt]||'🗄'}</span>{DB_LABELS[dt]||dt}
                  <span style={{ fontSize:10, background:'var(--bg3)', borderRadius:10, padding:'1px 6px', color:'var(--text3)' }}>{_grouped[dt].length}</span>
                </button>
              ))}
            </div>
            {/* App buttons for active DB type */}
            <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
              {(_grouped[_activeDb]||[]).map(app => (
                <button key={app.lable} onClick={() => selectApp(app.lable)}
                  style={{ padding:'7px 16px', borderRadius:8, cursor:'pointer', fontFamily:'var(--font-head)', fontWeight:700, fontSize:13, border:`2px solid ${selectedApp===app.lable ? DB_COLORS[_activeDb]||'var(--accent)' : 'var(--border)'}`, background:selectedApp===app.lable ? (DB_COLORS[_activeDb]||'#1d4ed8')+'15' : 'var(--bg3)', color:selectedApp===app.lable ? DB_COLORS[_activeDb]||'var(--accent)' : 'var(--text2)', transition:'all .15s' }}>
                  {app.lable}
                </button>
              ))}
            </div>
          </div>
        )}
      </Card>

      {selectedApp && (loading ? (
        <Card style={{ padding: 24, color: 'var(--text3)', fontSize: 13 }}>Loading config…</Card>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>

          {/* ── Bot Settings ── */}
          <Card style={{ padding: '20px 24px' }}>
            <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text)', marginBottom: 16 }}>Bot Settings</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 16, alignItems: 'start' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg3)' }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Enable Chatbot</div>
                  <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>Show bot in css-app</div>
                </div>
                <Toggle value={config.enabled} onChange={v => setCfg({ enabled: v })} />
              </div>
              <div>
                <label style={lbl}>Bot Name</label>
                <input value={config.botName} onChange={e => setCfg({ botName: e.target.value })} style={inp} placeholder="CSS Assistant" />
              </div>
              <div>
                <label style={lbl}>Welcome Message</label>
                <input value={config.welcome} onChange={e => setCfg({ welcome: e.target.value })} style={inp} placeholder="Hi! How can I help you?" />
              </div>
              <div>
                <label style={lbl}>No Match Message</label>
                <input value={config.noMatchMsg} onChange={e => setCfg({ noMatchMsg: e.target.value })} style={inp} placeholder="Sorry, I didn't understand that." />
              </div>
              <div>
                <label style={lbl}>Answer Mode</label>
                <select value={config.mode || 'direct'} onChange={e => setCfg({ mode: e.target.value as 'direct' | 'guided' })} style={inp}>
                  <option value="direct">Direct — answer at once</option>
                  <option value="guided">Question &amp; answer — choose an option</option>
                </select>
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4, lineHeight: 1.5 }}>
                  Question &amp; answer: typing only the slot keyword (e.g. <b>payable</b>) shows the slot's options as buttons
                  (Summary, Party Wise, Today …); click one to see its result. A full phrase like "payable today" still answers at once.
                  Each slot can override this.
                </div>
              </div>
            </div>
            {/* "load …" command: open a record (voucher) in its screen */}
            <div style={{ marginTop: 16 }}>
              <label style={lbl}>Record lookup SQL <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional — for "load …" in css-app)</span></label>
              <textarea value={config.recordLookup?.sql || ''} onChange={e => setCfg({ recordLookup: { sql: e.target.value } })}
                style={{ ...textarea, minHeight: 90 }} spellCheck={false}
                placeholder={"SELECT trim(h.transname) AS screen, h.postrecordid AS recid, h.voucher_number AS label\nFROM accountshdr h WHERE h.voucher_number ILIKE '%' || :rest || '%' LIMIT 10"} />
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4, lineHeight: 1.6 }}>
                In css-app, <b>load APAY/5</b>, <b>load Expense Journal PRO/3</b>, <b>load last Advance Payment</b> or <b>open voucher 26-27/APAY/5</b> opens
                the record in its screen; a voucher number in an answer table opens it on click. Columns: <code>screen</code> (page name),
                <code>recid</code> (record id), <code>label</code> (shown). Params: <code>:rest</code> the text, <code>:num</code> its last plain number,
                <code>:code</code> its last token with a digit (PRO/3) = <code>:codepre</code> (PRO/) + <code>:codenum</code> (3), <code>:words</code> the other words,
                <code>:screen</code> the screen named in the text, <code>:last</code> = Y for "load last …" (newest first), <code>:date_from</code> / <code>:date_to</code>
                (yyyy-mm-dd, from "today", "yesterday", a date or a period), <code>:amount</code> ("rs 25000", "25,000"; '' when not given), plus <code>:login_company</code> etc.
                <b>print APAY/5</b> opens the record and runs the screen's first print. <code>:nav</code> (next / prev) + <code>:navid</code> (a recid) for
                "next" / "previous". Any other columns (named as you like, e.g. <code>AS "Status"</code>) are the record's details for
                <b>status of APAY/5</b> / <b>who approved PUR/2</b>.
                Several rows → the user picks one. A code spoken in parts ("a pay 5") is tried joined (APAY/5) when nothing matches.
              </div>
              <TestPanel app={selectedApp} sql={config.recordLookup?.sql || ''} vals={testVals} setVals={setTestVals} />
            </div>
            <TamilWordsEditor value={config.tamilWords} onChange={v => setCfg({ tamilWords: v })} />
            <SummaryTestPanel app={selectedApp} config={config} vals={testVals} setVals={setTestVals} />
          </Card>

          {showUsage && <UsagePanel app={selectedApp} tamilWords={config.tamilWords}
            onAddTamil={(ta, en) => setConfig(c => ({ ...c, tamilWords: [...(c.tamilWords || []).filter(w => w.ta !== ta), { ta, en }] }))} />}

          {/* ── Query Slots as Tabs ── */}
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            {/* Tab bar */}
            <div style={{ display: 'flex', alignItems: 'center', borderBottom: '1px solid var(--border)', background: 'var(--bg3)', overflowX: 'auto' }}>
              {config.slots.map((slot, i) => (
                <div key={slot.id} style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                  <button onClick={() => setEditSlotId(slot.id)} style={{
                    padding: '11px 18px', border: 'none', cursor: 'pointer',
                    fontFamily: 'var(--font-head)', fontWeight: editSlotId === slot.id ? 700 : 500,
                    fontSize: 13,
                    background: 'transparent',
                    color: editSlotId === slot.id ? 'var(--accent)' : 'var(--text2)',
                    borderBottom: editSlotId === slot.id ? '2px solid var(--accent)' : '2px solid transparent',
                    marginBottom: -1, whiteSpace: 'nowrap', transition: 'color .1s',
                  }}>
                    {slot.label || `Slot ${i + 1}`}
                  </button>
                  <button onClick={e => { e.stopPropagation(); deleteSlot(slot.id) }}
                    title="Delete slot"
                    style={{ border: 'none', background: 'transparent', color: 'var(--danger,#ca0c45)', cursor: 'pointer', fontSize: 12, padding: '0 6px 0 0', opacity: 0.5, lineHeight: 1 }}
                    onMouseEnter={e => (e.currentTarget.style.opacity = '1')}
                    onMouseLeave={e => (e.currentTarget.style.opacity = '0.5')}>✕</button>
                </div>
              ))}
              <button onClick={addSlot} style={{
                padding: '10px 16px', border: 'none', background: 'transparent',
                color: 'var(--accent)', cursor: 'pointer', fontSize: 13, fontWeight: 700,
                flexShrink: 0, whiteSpace: 'nowrap', fontFamily: 'inherit',
              }}>+ Add Slot</button>
            </div>

            {/* Tab content */}
            {editSlot ? (
              <div style={{ padding: '24px 24px' }}>
                {/* order / copy: the slot order is the order of the Try: chips and options in css-app */}
                <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', marginTop: -10, marginBottom: 12, flexWrap: 'wrap' }}>
                  <Btn variant="ghost" size="sm" disabled={config.slots[0]?.id === editSlot.id} onClick={() => moveSlot(editSlot.id, -1)} title="Move this slot left (earlier in css-app)">◀ Move</Btn>
                  <Btn variant="ghost" size="sm" disabled={config.slots[config.slots.length - 1]?.id === editSlot.id} onClick={() => moveSlot(editSlot.id, 1)} title="Move this slot right (later in css-app)">Move ▶</Btn>
                  <Btn variant="ghost" size="sm" onClick={() => duplicateSlot(editSlot.id)} title="Copy this slot with its sub queries">⧉ Duplicate</Btn>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 16, marginBottom: 20 }}>
                  <div>
                    <label style={lbl}>Slot Label</label>
                    <input value={editSlot.label} onChange={e => setSlot(editSlot.id, { label: e.target.value })} style={inp} placeholder="e.g. Stock Balance" />
                    <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>Shown as result header</div>
                  </div>
                  <div>
                    <label style={lbl}>Keywords (comma separated)</label>
                    <input
                      value={kwInput}
                      onChange={e => {
                        // keep the raw text for typing, but update the slot now — parsing only on blur
                        // lost the keywords when Save or another slot was clicked straight after typing
                        setKwInput(e.target.value)
                        setSlot(editSlot.id, { keywords: e.target.value.split(',').map(k => k.trim()).filter(Boolean) })
                      }}
                      style={inp} placeholder="stock, balance, qty"
                    />
                    <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>Triggers this query</div>
                  </div>
                  <div>
                    <label style={lbl}>User Hint</label>
                    <input value={editSlot.hint} onChange={e => setSlot(editSlot.id, { hint: e.target.value })} style={inp} placeholder='e.g. Type "stock" to check stock' />
                    <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>Shown as suggestion chip</div>
                  </div>
                </div>

                <div>
                  <label style={lbl}>SQL Query</label>
                  <textarea
                    value={editSlot.sql}
                    onChange={e => setSlot(editSlot.id, { sql: e.target.value })}
                    style={{ ...textarea, minHeight: 140 }}
                    placeholder="SELECT item, qty FROM stock WHERE item ILIKE '%' || :search || '%' LIMIT 50"
                    spellCheck={false}
                  />
                  <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 5, lineHeight: 1.6 }}>
                    Use <code style={{ background: 'var(--bg3)', padding: '1px 5px', borderRadius: 4 }}>:search</code> (user typed text) ·
                    <code style={{ background: 'var(--bg3)', padding: '1px 5px', borderRadius: 4, marginLeft: 4 }}>:username</code> (logged-in user) ·
                    SELECT only — DML is blocked.
                  </div>
                  <TestPanel app={selectedApp} sql={editSlot.sql || ''} vals={testVals} setVals={setTestVals} />
                </div>

              <div style={{ marginTop: 16 }}>
                <label style={lbl}>Message Template <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional — for single-row results)</span></label>
                <input
                  value={editSlot.msgTemplate || ''}
                  onChange={e => setSlot(editSlot.id, { msgTemplate: e.target.value })}
                  style={inp}
                  placeholder="Hello {username}, Total Sale Count is {Total Sale Count} and Value is {Total Sale Value}"
                />
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4, lineHeight: 1.6 }}>
                  Use {'{'}<code style={{ background: 'var(--bg3)', padding: '1px 4px', borderRadius: 4 }}>column_name</code>{'}'} to insert SQL result values.
                  If blank, always shows table.
                </div>
              </div>

              <div style={{ marginTop: 16, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                <div>
                  <label style={lbl}>Open Page <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional)</span></label>
                  <input value={editSlot.linkPage || ''} onChange={e => setSlot(editSlot.id, { linkPage: e.target.value })}
                    style={inp} placeholder="report / screen name, e.g. apout" />
                </div>
                <div>
                  <label style={lbl}>Page Type</label>
                  <select value={editSlot.linkType || 'report'} onChange={e => setSlot(editSlot.id, { linkType: e.target.value as 'report' | 'screen' })} style={inp}>
                    <option value="report">Report</option>
                    <option value="screen">Screen</option>
                  </select>
                </div>
                <div>
                  <label style={lbl}>Button Text</label>
                  <input value={editSlot.linkLabel || ''} onChange={e => setSlot(editSlot.id, { linkLabel: e.target.value })}
                    style={inp} placeholder="Open report" />
                </div>
              </div>
              <LinkParamsEditor key={`lp-${editSlot.id}`} value={editSlot.linkParams} onChange={v => setSlot(editSlot.id, { linkParams: v })} />
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4, lineHeight: 1.6 }}>
                Shows a button under the answer that opens this page as a tab in css-app (only if the user has access to it).
              </div>

              <AccessEditor value={editSlot.access} onChange={v => setSlot(editSlot.id, { access: v })}
                users={accessLists.users} groups={accessLists.groups} roles={accessLists.roles} />
              <ChartEditor key={`c-${editSlot.id}`} value={editSlot.chart} onChange={v => setSlot(editSlot.id, { chart: v })}
                note="Sub queries use this unless they set their own." />
              <DrillEditor value={editSlot.drill} onChange={v => setSlot(editSlot.id, { drill: v })} slots={config.slots} slotId={editSlot.id} />
              <AlertEditor value={editSlot.alert} onChange={v => setSlot(editSlot.id, { alert: v })} />
              <SummaryEditor value={editSlot.summary} onChange={v => setSlot(editSlot.id, { summary: v })} />
              <InsightEditor value={editSlot.insight} onChange={v => setSlot(editSlot.id, { insight: v })}
                note="Sub queries use this too unless they have their own AI Insight switched on." />

              {/* Answer mode for this slot (guided = option buttons) */}
              <div style={{ marginTop: 16, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
                <div>
                  <label style={lbl}>Answer Mode</label>
                  <select value={editSlot.mode || ''} onChange={e => setSlot(editSlot.id, { mode: e.target.value as '' | 'direct' | 'guided' })} style={inp}>
                    <option value="">Bot default ({config.mode === 'guided' ? 'Question & answer' : 'Direct'})</option>
                    <option value="direct">Direct — answer at once</option>
                    <option value="guided">Question &amp; answer — choose an option</option>
                  </select>
                </div>
                <div>
                  <label style={lbl}>Question text <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(Q&amp;A)</span></label>
                  <input value={editSlot.guideText || ''} onChange={e => setSlot(editSlot.id, { guideText: e.target.value })} style={inp}
                    placeholder={`${editSlot.label || 'Slot'} — what would you like to see?`} />
                </div>
                <div>
                  <label style={lbl}>Main option label <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(slot SQL)</span></label>
                  <input value={editSlot.mainLabel || ''} onChange={e => setSlot(editSlot.id, { mainLabel: e.target.value })} style={inp} placeholder="Summary" />
                </div>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4, lineHeight: 1.6 }}>
                Question &amp; answer shows one button for the slot's own SQL (Main option) and one per sub query (its Name).
                A sub query marked Other text asks the user to type a name or code first.
              </div>

              {/* Sub queries: words after the slot keyword pick one ("payable party wise", "payable today") */}
              <div style={{ marginTop: 20, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                  <label style={{ ...lbl, marginBottom: 0 }}>Sub Queries <span style={{ fontWeight: 400, color: 'var(--text3)' }}>({(editSlot.subs || []).length})</span></label>
                  <Btn variant="ghost" size="sm" onClick={() => addSub(editSlot.id)}>+ Add Sub Query</Btn>
                </div>
                <div style={{ fontSize: 11, color: 'var(--text3)', lineHeight: 1.6, marginBottom: 10 }}>
                  The slot keyword picks this slot (e.g. <b>payable</b>); the words after it pick a sub query by its keywords
                  (e.g. <b>party wise</b>, <b>today</b>). Text no sub keyword matches goes to the sub query marked
                  <b> Other text</b> as <code style={{ background: 'var(--bg3)', padding: '1px 4px', borderRadius: 4 }}>:rest</code> (e.g. a party name or code).
                  Nothing after the slot keyword → the slot's own SQL above.
                </div>
                {(editSlot.subs || []).map((sb, si) => (
                  <div key={sb.id} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginBottom: 10, background: 'var(--bg2, transparent)' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
                      <div>
                        <label style={lbl}>Name</label>
                        <input value={sb.label || ''} onChange={e => setSub(editSlot.id, sb.id, { label: e.target.value })} style={inp} placeholder="e.g. Party Wise" />
                      </div>
                      <div>
                        <label style={lbl}>Keywords (comma separated)</label>
                        <input value={subKwRaw[sb.id] ?? (sb.keywords || []).join(', ')}
                          onChange={e => {
                            const v = e.target.value
                            setSubKwRaw(m => ({ ...m, [sb.id]: v }))
                            setSub(editSlot.id, sb.id, { keywords: v.split(',').map(k => k.trim()).filter(Boolean) })
                          }}
                          style={inp} placeholder="party wise, party, supplier wise" />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, justifyContent: 'space-between' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text2)', cursor: 'pointer', paddingBottom: 8 }}
                          title="Use this sub query for any other text after the slot keyword (e.g. a party name) — available as :rest">
                          <input type="checkbox" checked={!!sb.fallback} onChange={e => setSub(editSlot.id, sb.id, { fallback: e.target.checked })} />
                          Other text
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text2)', cursor: 'pointer', paddingBottom: 8 }}
                          title="Question & answer mode: clicking this option first asks for a name or code (sent as :rest)">
                          <input type="checkbox" checked={!!sb.needsText} onChange={e => setSub(editSlot.id, sb.id, { needsText: e.target.checked })} />
                          Ask for text
                        </label>
                        <div style={{ display: 'flex', gap: 4, paddingBottom: 4 }}>
                          <Btn variant="ghost" size="sm" disabled={si === 0} onClick={() => moveSub(editSlot.id, sb.id, -1)} title="Move up">↑</Btn>
                          <Btn variant="ghost" size="sm" disabled={si === (editSlot.subs || []).length - 1} onClick={() => moveSub(editSlot.id, sb.id, 1)} title="Move down">↓</Btn>
                          <Btn variant="ghost" size="sm" onClick={() => deleteSub(editSlot.id, sb.id)} title="Remove sub query">✕</Btn>
                        </div>
                      </div>
                    </div>
                    {(sb.fallback || sb.needsText) && (
                      <div style={{ marginTop: 8 }}>
                        <label style={lbl}>Ask text <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(Q&amp;A mode — shown when this option is clicked)</span></label>
                        <input value={sb.askText || ''} onChange={e => setSub(editSlot.id, sb.id, { askText: e.target.value })} style={inp}
                          placeholder={`Type the ${sb.label || 'value'} to search (name or code)`} />
                        <label style={{ ...lbl, marginTop: 8 }}>Suggestion SQL <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional — list shown while typing)</span></label>
                        <textarea value={sb.suggestSql || ''} onChange={e => setSub(editSlot.id, sb.id, { suggestSql: e.target.value })}
                          style={{ ...textarea, minHeight: 60 }} spellCheck={false}
                          placeholder={"SELECT mname, mname || ' (' || mcode || ')' FROM master WHERE mname ILIKE '%' || :rest || '%' ORDER BY 1 LIMIT 20"} />
                        <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4, lineHeight: 1.5 }}>
                          <code style={{ background: 'var(--bg3)', padding: '1px 4px', borderRadius: 4 }}>:rest</code> = what the user typed so far.
                          Column 1 is the value sent, column 2 (optional) the text shown. Max 20 rows.
                        </div>
                      </div>
                    )}
                    <div style={{ marginTop: 8 }}>
                      <label style={lbl}>SQL</label>
                      <textarea value={sb.sql || ''} onChange={e => setSub(editSlot.id, sb.id, { sql: e.target.value })}
                        style={{ ...textarea, minHeight: 90 }} spellCheck={false}
                        placeholder="SELECT ... WHERE m.mname ILIKE '%' || :rest || '%'" />
                      <TestPanel app={selectedApp} sql={sb.sql || ''} vals={testVals} setVals={setTestVals} />
                    </div>
                    <div style={{ marginTop: 8 }}>
                      <label style={lbl}>Message Template <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional — blank shows a table)</span></label>
                      <input value={sb.msgTemplate || ''} onChange={e => setSub(editSlot.id, sb.id, { msgTemplate: e.target.value })} style={inp}
                        placeholder="Due today: {Today} ({Today Bills} bills)" />
                    </div>
                    <div style={{ marginTop: 8, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
                      <div>
                        <label style={lbl}>Open Page <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(blank = slot's)</span></label>
                        <input value={sb.linkPage || ''} onChange={e => setSub(editSlot.id, sb.id, { linkPage: e.target.value })} style={inp} placeholder="e.g. apout" />
                      </div>
                      <div>
                        <label style={lbl}>Page Type</label>
                        <select value={sb.linkType || 'report'} onChange={e => setSub(editSlot.id, sb.id, { linkType: e.target.value as 'report' | 'screen' })} style={inp}>
                          <option value="report">Report</option>
                          <option value="screen">Screen</option>
                        </select>
                      </div>
                      <div>
                        <label style={lbl}>Button Text</label>
                        <input value={sb.linkLabel || ''} onChange={e => setSub(editSlot.id, sb.id, { linkLabel: e.target.value })} style={inp} placeholder="Open report" />
                      </div>
                    </div>
                    <LinkParamsEditor key={`lp-${sb.id}`} value={sb.linkParams} onChange={v => setSub(editSlot.id, sb.id, { linkParams: v })} />
                    <ChartEditor key={`c-${sb.id}`} value={sb.chart} onChange={v => setSub(editSlot.id, sb.id, { chart: v })}
                      note="Table here = the slot's default view applies." />
                    <DrillEditor value={sb.drill} onChange={v => setSub(editSlot.id, sb.id, { drill: v })} slots={config.slots} slotId={editSlot.id} />
                    <AlertEditor value={sb.alert} onChange={v => setSub(editSlot.id, sb.id, { alert: v })} />
                    <SummaryEditor value={sb.summary} onChange={v => setSub(editSlot.id, sb.id, { summary: v })} />
                    <InsightEditor value={sb.insight} onChange={v => setSub(editSlot.id, sb.id, { insight: v })}
                      note="Off here = the slot's AI Insight setting applies." />
                  </div>
                ))}
              </div>

                {/* Keyword preview chips */}
                {editSlot.keywords.length > 0 && (
                  <div style={{ marginTop: 16, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11, color: 'var(--text3)', fontWeight: 600 }}>Triggers:</span>
                    {editSlot.keywords.map(kw => (
                      <span key={kw} style={{ fontSize: 11, background: 'rgba(7,71,189,.1)', color: 'var(--accent)', padding: '2px 8px', borderRadius: 5, fontWeight: 600 }}>{kw}</span>
                    ))}
                    {editSlot.hint && <span style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 8 }}>💬 {editSlot.hint}</span>}
                  </div>
                )}
              </div>
            ) : (
              <div style={{ padding: '48px 24px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, color: 'var(--text3)' }}>
                <div style={{ fontSize: 28 }}>🤖</div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>Click + Add Slot to create a query</div>
              </div>
            )}
          </Card>
        </div>
      ))}
    </div>
  )
}