import { useState, useLayoutEffect, useRef } from 'react'
import { textFormat } from '../utils/textFormat'
import { appService } from '../services/AppService'
import { queryData } from '../api'

// ── Types ─────────────────────────────────────────────────────────────────────
export interface AppParameter {
  id: string
  name: string
  title: string
  type: 'parameter' | 'variable'
  valueType: string   // 'query'|'Query'|'value'|'Value'|'expression'|'Expression'
  value: any
  hidden: boolean
}

interface SelectOption { label: string; value: string }

interface Props {
  open: boolean
  parameters: AppParameter[]
  onOk: () => void
  onLogout: () => void
  // When true, the window is NOT shown: parameters resolve to their first
  // option (and expression/hidden variables compute), then commit automatically.
  // Used for users whose `application` flag is not 'T'.
  autoConfirm?: boolean
}

// ── textFormat: replace {varname} tokens with variable values ─────────────────

// ── Simple expression evaluator for value/expression type variables ───────────
// Handles three patterns:
//   1. Plain variable name  e.g. "username"       → vars["username"]
//   2. JS expression        e.g. "a + b"          → new Function eval
//   3. Literal value        e.g. "2024"            → returned as-is
function evalExpression(expr: string, vars: Record<string, any>): any {
  if (!expr) return null
  // Direct variable key lookup first (most common case: value = "username")
  if (/^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(expr.trim())) {
    const key = expr.trim()
    if (key in vars) return vars[key]
  }
  try {
    // eslint-disable-next-line no-new-func
    return new Function(...Object.keys(vars), `return (${expr})`)(...Object.values(vars))
  } catch {
    return expr   // return raw value as fallback
  }
}

export default function AppParameterModal({ open, parameters, onOk, onLogout, autoConfirm }: Props) {
  const [values,     setValues]     = useState<Record<string, any>>({})
  const [options,    setOptions]    = useState<Record<string, SelectOption[]>>({})
  // same options, readable inside async chains (auto-confirm) where state would be stale
  const optsRef = useRef<Record<string, SelectOption[]>>({})
  /** Display text of each chosen value (list label, e.g. company NAME for an id) — shown in the user menu. */
  const recordLabels = (picked: Record<string, any>) => {
    const labels: Record<string, string> = { ...((appService as any).paramLabels ?? {}) }
    for (const [name, v] of Object.entries(picked)) {
      const opt = (optsRef.current[name] ?? options[name] ?? []).find(o => String(o.value) === String(v))
      labels[name] = opt ? String(opt.label ?? opt.value) : (v === null || v === undefined ? '' : String(v))
    }
    ;(appService as any).paramLabels = labels
  }
  const [loading,    setLoading]    = useState<Record<string, boolean>>({})
  const [errors,     setErrors]     = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  // Background work still running (open sequence, dependent lists, variable queries).
  // OK stays disabled until every list and variable has finished loading.
  const [pending, setPending] = useState(0)
  const track = <T,>(p: Promise<T>): Promise<T> => {
    setPending(n => n + 1)
    return p.finally(() => setPending(n => Math.max(0, n - 1)))
  }
  const busy = pending > 0 || Object.values(loading).some(Boolean)

  const primary = (getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()) || (window as any).__cssAppPrimary || appService.profile?.theme?.light?.primary || '#0d5eaa'

  // ── On open: resolve hidden params first, THEN load visible options ─────────
  useLayoutEffect(() => {
    if (!open) return
    // 1. Resolve all hidden params + variables first (e.g. login_company)
    void track(updateVariables(null).then(() => {
      const hasVisible = parameters.some(p => p.type === 'parameter' && !p.hidden)
      if (!hasVisible) {
        Object.assign(appService.variables, appService.variables)
        onOk()
        return
      }
      // 2. THEN load visible param options sequentially (login_state needs login_company)
      const visibleParamsList = parameters.filter(p => p.type === 'parameter' && !p.hidden)
      return visibleParamsList.reduce(
        (chain, p) => chain.then(() =>
          loadOptions(p).then(autoVal => {
            if (autoVal) return updateVariables(p.name)
          })
        ),
        Promise.resolve()
      ).then(() => {
        // application !== 'T' → no window: first options are already selected
        // into appService.variables, expressions/hidden params are resolved,
        // so persist and proceed without user interaction.
        if (autoConfirm) commitAuto()
      })
    }))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // ── mirrors Oracle updateVariables(changedName) ───────────────────────────
  // Handles three cases:
  //   1. type='variable'            → expression / value / query, always auto-resolved
  //   2. type='parameter', hidden=true  → query auto-resolved (first row, no UI)
  //   3. type='parameter', hidden=false → shown in modal, user picks — skip here
  const updateVariables = async (changedName: string | null) => {
    const allVars = appService.variables as Record<string, any>

    const idx = changedName
      ? parameters.findIndex(p => p.name === changedName)
      : -1

    // Everything listed after the changed parameter, PLUS any hidden parameter / variable listed
    // before it that uses the changed value ({name} in a query, or name in an expression) —
    // otherwise such a variable keeps the value computed before the user picked anything.
    const usesChanged = (p: AppParameter) => {
      if (!changedName || p.type === 'parameter' && !p.hidden) return false
      const text = String(p.value ?? '')
      const n = changedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return new RegExp(`\\{${n}\\}`, 'i').test(text) || new RegExp(`(^|[^A-Za-z0-9_])${n}(?![A-Za-z0-9_])`, 'i').test(text)
    }
    const toProcess = idx > -1
      ? parameters.filter((p, i) => i > idx || (i < idx && usesChanged(p)))
      : parameters

    for (const v of toProcess) {
      // visible parameter — user picks in the modal, skip auto-resolve
      if (v.type === 'parameter' && !v.hidden) continue

      const val = v.value
      const appName = (allVars.appname as string) || appService.appName

      // hidden parameter with query → run SQL and take first row first column
      if (v.type === 'parameter' && v.hidden && val) {
        try {
          const sql = textFormat(String(val), allVars)
          const { data } = await queryData(appName, sql, allVars)
          if (data.status && Array.isArray(data.rows) && data.rows.length > 0) {
            const firstVal = Object.values(data.rows[0])[0] as any
            allVars[v.name] = firstVal
            setValues(prev => ({ ...prev, [v.name]: firstVal }))
          } else {
            allVars[v.name] = null
          }
        } catch {
          allVars[v.name] = null
        }
        continue
      }

      // variable type — expression / value / query
      if (v.valueType.toLowerCase() !== 'query' && val !== undefined && val !== null && val !== '') {
        const result = evalExpression(String(val), allVars)
        allVars[v.name] = result
        setValues(prev => ({ ...prev, [v.name]: result }))
      } else if (val) {
        try {
          const sql = textFormat(String(val), allVars)
          const { data } = await queryData(appName, sql, allVars)
          if (data.status && Array.isArray(data.rows) && data.rows.length > 0) {
            const firstVal = Object.values(data.rows[0])[0] as any
            allVars[v.name] = firstVal
            setValues(prev => ({ ...prev, [v.name]: firstVal }))
          } else {
            allVars[v.name] = null
          }
        } catch {
          allVars[v.name] = null
        }
      }
    }
  }

  // ── Load dropdown options for one parameter ───────────────────────────────
  const loadOptions = async (param: AppParameter) => {
    if (param.type !== 'parameter' || !param.value) return
    const allVars  = appService.variables as Record<string, any>
    const appName  = (allVars.appname as string) || appService.appName
    if (!appName) return

    setLoading(prev => ({ ...prev, [param.name]: true }))
    try {
      const sql = textFormat(String(param.value), allVars)
      const { data } = await queryData(appName, sql, allVars)
      if (data.status && Array.isArray(data.rows) && data.rows.length > 0) {
        const firstKey = Object.keys(data.rows[0])[0]
        const opts: SelectOption[] = data.rows.map((row: Record<string, unknown>) => ({
          label: String(row[firstKey]),
          value: String(row[firstKey]),
        }))
        optsRef.current[param.name] = opts
        setOptions(prev => ({ ...prev, [param.name]: opts }))
        // Auto-select if only one option, OR pre-select first option as default
        // (user can change it; first option is the most common choice)
        const currentVal = values[param.name] ?? allVars[param.name]
        const autoVal = opts.length === 1
          ? opts[0].value          // single option → force select
          : (!currentVal && opts.length > 0)
            ? opts[0].value        // no current value → pre-select first
            : currentVal           // keep existing selection
        if (autoVal && autoVal !== currentVal) {
          allVars[param.name] = autoVal
          setValues(prev => ({ ...prev, [param.name]: autoVal }))
          setErrors(prev => ({ ...prev, [param.name]: '' }))
          // signal to the caller that the value changed (single option OR first of several
          // pre-selected) → hidden parameters / variables that use it are recomputed
          return autoVal
        }
        if (opts.length === 1) {
          return opts[0].value  // signal to caller that value was auto-set
        }
      } else {
        optsRef.current[param.name] = []
      setOptions(prev => ({ ...prev, [param.name]: [] }))
      }
    } catch {
      optsRef.current[param.name] = []
      setOptions(prev => ({ ...prev, [param.name]: [] }))
    } finally {
      setLoading(prev => ({ ...prev, [param.name]: false }))
    }
    return null
  }

  // ── Value change: write to variables + cascade downstream ─────────────────
  const handleChange = (name: string, val: string) => {
    setValues(prev => ({ ...prev, [name]: val }))
    setErrors(prev => ({ ...prev, [name]: '' }))
    const allVars = appService.variables as Record<string, any>
    allVars[name] = val
    // Reload downstream parameters that depend on this value — sequentially
    const idx = parameters.findIndex(p => p.name === name)
    if (idx > -1) {
      const downstream = parameters
        .slice(idx + 1)
        .filter(p => p.type === 'parameter' && !p.hidden)
      // Run downstream sequentially, then updateVariables so hidden deps (login_stateid) resolve
      void track(downstream.reduce(
        (chain, p) => chain.then(() => loadOptions(p).then(autoVal => {
          if (autoVal) return updateVariables(p.name)
        })),
        Promise.resolve()
      ).then(() => updateVariables(name)))
    }
  }

  // ── Auto-commit (no UI) — used when autoConfirm is on ─────────────────────
  // First options are already written into appService.variables by loadOptions,
  // and hidden/expression vars by updateVariables. Persist the visible params
  // exactly like handleOk would, then proceed.
  const commitAuto = () => {
    const allVars = appService.variables as Record<string, any>
    const appName = (allVars.appname as string) || appService.appName
    const visible = parameters.filter(p => p.type === 'parameter' && !p.hidden)
    const picked: Record<string, any> = {}
    visible.forEach(p => { picked[p.name] = allVars[p.name] })
    const existing: Record<string, unknown> = (() => {
      try { return JSON.parse(localStorage.getItem('appParamValue') || '{}') as Record<string, unknown> }
      catch { return {} }
    })()
    const merged = { ...existing, [appName]: { ...(existing[appName] as object || {}), ...picked } }
    localStorage.setItem('appParamValue', JSON.stringify(merged))
    Object.assign(appService.variables, picked)
    recordLabels(picked)
    onOk()
  }

  // ── Validate + commit ─────────────────────────────────────────────────────
  const handleOk = () => {
    if (busy || submitting) return          // still loading — wait (also blocks Enter)
    const newErrors: Record<string, string> = {}
    parameters
      .filter(p => p.type === 'parameter' && !p.hidden)
      .forEach(p => {
        if (!values[p.name]) newErrors[p.name] = `${p.title} is required`
      })
    if (Object.keys(newErrors).length) { setErrors(newErrors); return }

    setSubmitting(true)
    // Persist to localStorage — mirrors Oracle localStorage.setItem("appParamValue",…)
    const appName = ((appService.variables as Record<string, any>).appname as string) || appService.appName
    const existing: Record<string, unknown> = (() => {
      try { return JSON.parse(localStorage.getItem('appParamValue') || '{}') as Record<string, unknown> }
      catch { return {} }
    })()
    const merged = { ...existing, [appName]: { ...(existing[appName] as object || {}), ...values } }
    localStorage.setItem('appParamValue', JSON.stringify(merged))
    Object.assign(appService.variables, values)
    recordLabels(values)
    setSubmitting(false)
    onOk()
  }

  if (!open || autoConfirm) return null

  const visibleParams = parameters.filter(p => p.type === 'parameter' && !p.hidden)

  // ── Styles ────────────────────────────────────────────────────────────────
  const overlay: React.CSSProperties = {
    position: 'fixed', inset: 0, zIndex: 1000,
    background: 'rgba(100,100,100,0.65)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  }
  const modal: React.CSSProperties = {
    background: '#fff', borderRadius: 10,
    width: '30%', minWidth: 340, maxWidth: 520,
    boxShadow: '0 8px 40px rgba(0,0,0,0.22)',
    fontFamily: 'Outfit, sans-serif', overflow: 'hidden',
  }
  const fieldWrap: React.CSSProperties = { marginBottom: 14 }
  const labelSty: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 4,
    fontSize: 13, fontWeight: 500, color: '#374151', marginBottom: 5,
  }
  const selSty = (hasError: boolean): React.CSSProperties => ({
    width: '100%', padding: '7px 28px 7px 10px',
    border: `1px solid ${hasError ? '#ef4444' : '#d1d5db'}`,
    borderRadius: 5, fontSize: 13,
    fontFamily: 'Outfit, sans-serif',
    color: '#111', background: '#fff',
    outline: 'none', appearance: 'none' as const,
    boxSizing: 'border-box' as const, cursor: 'pointer',
  })

  return (
    <div style={overlay}>
      <div style={modal}>

        {/* Header */}
        <div style={{ padding: '16px 20px 14px', borderBottom: '1px solid #f0f0f0' }}>
          <span style={{ fontWeight: 700, fontSize: 15, color: '#111' }}>Parameter</span>
        </div>

        {/* Body */}
        <div style={{ padding: '16px 20px', maxHeight: '60vh', overflowY: 'auto' }}>
          {visibleParams.length === 0 ? (
            <div style={{ color: '#9ca3af', fontSize: 13, textAlign: 'center', padding: '12px 0' }}>
              No parameters required.
            </div>
          ) : visibleParams.map(param => (
            <div key={param.name} style={fieldWrap}>
              <label style={labelSty}>
                <span style={{ color: '#ef4444', fontSize: 12 }}>*</span>
                {param.title}
              </label>
              <div style={{ position: 'relative' }}>
                <select
                  value={values[param.name] ?? ''}
                  onChange={e => handleChange(param.name, e.target.value)}
                  style={selSty(!!errors[param.name])}
                  disabled={loading[param.name]}
                >
                  <option value="">
                    {loading[param.name] ? 'Loading…' : '— Select —'}
                  </option>
                  {(options[param.name] ?? []).map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
                <span style={{
                  position: 'absolute', right: 9, top: '50%',
                  transform: 'translateY(-50%)',
                  pointerEvents: 'none', color: '#9ca3af', fontSize: 10,
                }}>
                  {loading[param.name] ? '⟳' : '▼'}
                </span>
              </div>
              {errors[param.name] && (
                <div style={{ fontSize: 11, color: '#ef4444', marginTop: 3 }}>
                  {errors[param.name]}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Footer */}
        <div style={{
          padding: '12px 20px', borderTop: '1px solid #f0f0f0',
          display: 'flex', justifyContent: 'flex-end', gap: 10,
        }}>
          <button
            onClick={onLogout}
            style={{
              padding: '7px 20px', borderRadius: 5,
              border: '1px solid #d1d5db', background: '#fff',
              color: '#374151', fontSize: 13,
              fontFamily: 'Outfit, sans-serif', cursor: 'pointer',
            }}
            onMouseEnter={e => (e.currentTarget.style.background = '#f9fafb')}
            onMouseLeave={e => (e.currentTarget.style.background = '#fff')}
          >
            Logout
          </button>
          <button
            onClick={handleOk}
            disabled={submitting || busy}
            title={busy ? 'Please wait — loading…' : undefined}
            style={{
              padding: '7px 24px', borderRadius: 5,
              border: 'none', background: primary,
              color: '#fff', fontSize: 13, fontWeight: 600,
              fontFamily: 'Outfit, sans-serif',
              cursor: submitting || busy ? 'not-allowed' : 'pointer',
              opacity: submitting || busy ? 0.55 : 1, minWidth: 64,
            }}
          >
            {busy ? 'Loading…' : 'OK'}
          </button>
        </div>
      </div>

      <style>{`select option { background: #fff; color: #111; }`}</style>
    </div>
  )
}