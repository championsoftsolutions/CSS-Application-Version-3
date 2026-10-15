/**
 * textFormat — fill {name} tokens in application parameter / variable SQL with variable values.
 * Shared by AppService.loadApplication (first pass after login) and the Parameter window, so
 * both build exactly the same SQL.
 *   {username} / {appname}: inside '…' → text with quotes doubled; elsewhere → a name
 *   (letters, digits, _ only) — same rule as the server's Startup SQL, so names built from them
 *   match (e.g. {username}_company_list → ravi_k_company_list for "ravi.k").
 *   Other {name}: the value as text; missing / null → ''.
 */
export function textFormat(template: string, vars: Record<string, any>): string {
  if (!template) return template
  // {username} / {appname} follow the same rule as the server's Startup SQL, so names built from
  // them match (e.g. {username}_company_list → ravi_k_company_list for "ravi.k"):
  //   inside '…' → text with quotes doubled;  elsewhere → a name: letters, digits, _ only
  let out = '', inStr = false, i = 0
  while (i < template.length) {
    const c = template[i]
    if (c === "'") { if (inStr && template[i + 1] === "'") { out += "''"; i += 2; continue } inStr = !inStr; out += c; i++; continue }
    const m = c === '{' ? template.slice(i).match(/^\{([a-zA-Z_][a-zA-Z0-9_.]*)\}/) : null
    if (m) {
      const k = m[1], val = vars[k]
      let txt = val !== undefined && val !== null ? String(val) : ''
      if (/^(username|appname)$/i.test(k)) txt = inStr ? txt.replace(/'/g, "''") : (txt.replace(/[^A-Za-z0-9_]/g, '_') || '_')
      out += txt; i += m[0].length; continue
    }
    out += c; i++
  }
  return out
}