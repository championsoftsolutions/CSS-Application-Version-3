import { Subject }    from './Subject'
import { textFormat } from '../utils/textFormat'
import toast from 'react-hot-toast'
import { emit, on }   from './eventBus'
import {
  apiInstance, getApps, loginApp,
  getMenuList, getFormData, getReports, getReportData, getAppProps,
} from '../api'
import { dpdpService } from './DPDPService'

// ── Types ─────────────────────────────────────────────────────────────────────

export type ApplicationProperties = {
  general: {
    applicationTitle:       string
    applicationDescription: string
    applicationIcon:        string
    applicationLogo:        string
  }
  parameters: {
    id:        string
    name:      string
    title:     string
    type:      'parameter' | 'variable'
    valueType: 'query' | 'value' | 'expression'
    value:     any
    hidden:    boolean
  }[]
  themes?: Record<string, any>
  others?: {
    loginControl:      boolean
    loginStartTime:    string
    loginEndTime:      string
    idleSession:       boolean
    idleTimeout:       string
    idleTimeoutNotify: string
    passwordResetDays: string
    notifications:     boolean
    dpdpEnabled?:      boolean
  }
  startupSql?:        string    // run on the server after login, before parameters / variables
  startupSqlEnabled?: boolean
}

// ── fetchMenu — mirrors Oracle fetchMenu (reads csspages via /menu) ──────────
async function fetchMenu(appName: string): Promise<any[]> {
  try {
    const { data } = await getMenuList(appName)
    // /menu returns { menu: [...] } from csspages table
    const rows = data.menu || data.forms || []
    return rows.map((f: any) => ({
      ...f,
      name:     (f.name     || '').trim(),
      caption:  (f.caption  || '').trim(),
      visible:  f.visible   ?? 'T',
      type:     f.type      ?? 'p',
      pagetype: f.pagetype  ?? 'Screen',
      pagecat:  f.pagecat   ?? '',
      parent:   f.parent    ?? null,
      pageord:  f.pageord   ?? 0,
      levelno:  f.levelno   ?? 0,
      url:      f.url       ?? '',
      pagedata: f.pagedata  ?? null,
    }))
  } catch {
    return []
  }
}

// ── fetchPage — mirrors Oracle fetchPage ──────────────────────────────────────
async function fetchPage(appName: string, pageName: string): Promise<any> {
  const { data } = await getFormData(appName, pageName)
  return data.data ?? data
}

// ── fetchApplication — mirrors Oracle fetchApplication ───────────────────────
async function fetchApplication(appName: string): Promise<ApplicationProperties> {
  try {
    const res = await getAppProps(appName)
    if (!res.data?.success && !res.data?.appprops) {
      throw new Error('application parameter loading failed.')
    }
    const props = res.data.appprops ?? res.data

    // Startup SQL (css-dev → Application Parameters → Startup SQL) — kept through both shapes
    const startup = { startupSql: props?.startupSql ?? '', startupSqlEnabled: props?.startupSqlEnabled !== false }

    if (props?.version === '2.0.0') {
      return { general: props.general, parameters: props.parameters ?? [], others: props.others, themes: props.theme, ...startup }
    }

    const Company  = props.Company  ?? props.general  ?? {}
    const Variable = props.Variable ?? props.parameters ?? []
    return {
      general: {
        applicationTitle:       Company.name ?? Company.applicationTitle ?? appName,
        applicationDescription: Company.applicationDescription ?? '',
        applicationIcon:        Company.applicationIcon ?? '',
        applicationLogo:        Company.logoPath ?? Company.applicationLogo ?? '',
      },
      parameters: Array.isArray(Variable)
        ? Variable.map((x: any) => ({
            id:        x.vname  ?? x.id   ?? x.name,
            type:      x.type === 'Parameter' ? 'parameter' : 'variable',
            name:      x.vname  ?? x.name,
            title:     x.caption ?? x.title,
            valueType: 'query',
            value:     x.sql   ?? x.value ?? null,
            hidden:    x.hidden ?? false,
          }))
        : [],
      themes: props.theme ?? props.themes,
      ...startup,
    }
  } catch (e: any) {
    // Not critical — return empty defaults
    return {
      general: {
        applicationTitle: appName, applicationDescription: '',
        applicationIcon: '', applicationLogo: '',
      },
      parameters: [],
    }
  }
}

// ── buildDataTree — mirrors Oracle buildDataTree ──────────────────────────────
export const buildDataTree = (
  items: any[], id: any, key: string, parentKey: string,
): any[] =>
  items
    .filter(item => item[parentKey] === id)
    .map(item => ({
      ...item,
      children: buildDataTree(items, item[key], key, parentKey),
    }))

// ── version_upgrade_to_1_7_0 — mirrors Oracle exactly ────────────────────────
export function version_upgrade_to_1_7_0(json: any): any {
  const isContainerType = (item: any) =>
    item.id !== undefined && item.type === 'container'

  return {
    ...json,
    version: '1.7.0',
    documents: (json.documents || []).map((x: any) => ({
      ...x,
      groups: (x.groups || []).map((y: any) => {
        if (isContainerType(y)) return {
          ...y,
          collapsible: y.collapsible !== false,
          mcols: y.mcols ?? 1,
          tcols: y.tcols ?? 2,
        }
        // v1.7 groups use type:'group' — spread all props to preserve collapsible etc.
        if (y.type === 'group') return {
          ...y,
          collapsible: y.collapsible !== false,
          cols:  y.cols  ?? 24,
          mcols: y.mcols ?? 1,
          tcols: y.tcols ?? 2,
        }
        // Legacy format — rebuild minimal group object
        return {
          id:          y.name ?? y.id,
          title:       y.title,
          styles:      y.styles,
          showTitle:   y.showTitle,
          collapsible: y.collapsible !== false,
          items: (y.items || []).map((z: any) => ({
            id:   z.field?.key ?? z.id,
            type: z.field?.fieldType ?? z.type,
            name: z.field?.name      ?? z.name,
          })),
          type: 'container',
          cols:  y.cols  ?? 24,
          mcols: y.mcols ?? 1,
          tcols: y.tcols ?? 2,
        }
      }),
      fields: (x.fields || []).map((y: any) => ({
        ...y,
        exprMode: y.expression
          ? 'expr'
          : (y.sql?.sql && y.modeOfEntry === 'Input')
            ? 'sql'
            : (y.exprMode ?? 'none'),
      })),
    })),
  }
}

// ── AppService ────────────────────────────────────────────────────────────────

export class AppService {

  // ── Identity ───────────────────────────────────────────────────────────────
  isLogged:     boolean   = false
  appName:      string    = ''
  projectName:  string    = ''
  currentUser:  string    | undefined
  loginTime:    Date      = new Date()
  serverConfig: any

  // ── State ──────────────────────────────────────────────────────────────────
  variables:    any       = {}
  menuList:     any[]     = []
  rawMenu:      any[]     = []
  currentPage:  any       = undefined
  userFunctions: any      = {}
  idleTimer:    any
  idleModal:    any
  /** Compiled app-level functions from {appName}.cssjs — available in all form event scopes */
  appFunctions: Record<string, (...args: any[]) => any> = {}

  appProperties: ApplicationProperties = {
    general: {
      applicationTitle: '', applicationDescription: '',
      applicationIcon: '', applicationLogo: '',
    },
    parameters: [],
  }

  // ── profile — mirrors Oracle profile exactly ───────────────────────────────
  profile: {
    companytitle:       string
    companydescription: string
    logoPath:           string
    allowMobile:        boolean
    allowDesktop:       boolean
    allowTablet:        boolean
    messages:           string[]
    theme: {
      light: { primary: string; secondary: string }
      dark:  any
    }
    notifications:       boolean
    notificationsConfig: {
      query:                    string
      checkInterval:            number
      autoDismissAfter:         number
      maxNotifications:         number
      position:                 'top-right'|'top-left'|'bottom-right'|'bottom-left'|'top-center'|'bottom-center'
      playSound:                boolean
      markAsReadTable:          string
      enableBrowserNotification:boolean
    }
    licence:    boolean
    licenceMSG: string
    licData: {
      clientName:       string
      noOfUsers:        string
      noOfApplications: string
    }
    customTheme: boolean
  } = {
    companytitle: '', companydescription: '', logoPath: '',
    customTheme: false,
    allowMobile: false, allowDesktop: false, allowTablet: false,
    messages: [],
    theme: { light: { primary: '#0747bd', secondary: '#ca0c45' }, dark: undefined },
    notifications: false,
    notificationsConfig: {
      query: `SELECT NOTIFICATION_ID as ID, TITLE, MESSAGE, TYPE, PRIORITY, LINK, CREATED_DATE
              FROM notification_table
              WHERE STATUS = 'PENDING'
                AND (SHOW_FROM IS NULL OR SHOW_FROM <= NOW())
                AND (SHOW_UNTIL IS NULL OR SHOW_UNTIL >= NOW())
                AND (USER_ID = :USERNAME OR USER_ID IS NULL)
              ORDER BY CASE PRIORITY WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
                       CREATED_DATE DESC`,
      checkInterval:             30000,
      autoDismissAfter:          0,
      maxNotifications:          5,
      position:                  'top-right',
      playSound:                 true,
      markAsReadTable:           'notification_table',
      enableBrowserNotification: true,
    },
    licence: false, licenceMSG: '',
    licData: { clientName: '', noOfUsers: '', noOfApplications: '' },
  }

  // ── Subjects — mirrors Oracle Subject<any> ────────────────────────────────
  menuSubject:         Subject<any> = new Subject()
  pageSubject:         Subject<any> = new Subject()
  activeMenu:          Subject<any> = new Subject()
  isLoginSubject:      Subject<any> = new Subject()
  notificationSubject: Subject<any[]> = new Subject()  // pushes notification rows
  latestNotifications: any[] = []                       // cache for late subscribers
  /** All pending notifications for the badge — the list (latestNotifications) is capped */
  notificationTotal = 0
  /** Bumped on stop / logout / app switch: a poll answered after that is dropped */
  private _notifGen = 0
  /** Re-poll now (WebSocket push, after mark-all) — set while polling runs */
  refreshNotifications: () => void = () => {}

  private _notifTimer: ReturnType<typeof setInterval> | null = null

  // Registered by the host (Home) so form action scripts can open a screen/report
  // as a tab via form.openReport(...) / form.openScreen(...) / form.navigate(...).
  onOpenPage?: (ltype: 'screen' | 'report', name: string, params?: Record<string, any>, popUp?: boolean, popupSize?: { width?: number; height?: number }) => void

  private _eventDispose: (() => void)[] = []

  constructor() {
    this._loadSettings()
  }

  private _loadSettings() {
    this.serverConfig = {
      SERVER_API: '/',
      API_URL:    '/api',
      PORT:       typeof window !== 'undefined' ? window.location.port : '',
    }
  }

  // ── getSettings — mirrors Oracle getSettings ──────────────────────────────
  getSettings = async (app?: string) => {
    try {
      const url = app
        ? `/api/v3/app/appsetting?app=${encodeURIComponent(app)}`
        : '/api/v3/app/appsetting'
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${sessionStorage.getItem('css-app-token')}` },
      })
      if (res.ok) {
        const settings = await res.json()
        if (settings && typeof settings.settings === 'object') {
          this.profile = {
            ...this.profile,
            ...settings.settings,
            licence:    settings.status,
            licenceMSG: settings.message,
          }
        }
      }
    } catch {}
  }

  // ── getAppList — mirrors Oracle getAppList ────────────────────────────────
  getAppList = async () => {
    try {
      const { data } = await getApps()
      if (data.status === false) {
        return {
          apps:     [],
          licError: data.message || 'Licence validation failed',
          licData:  data.licData ?? null,
        }
      }
      const list = (data.apps || []) as any[]
      return {
        apps:     list.map((x: any) => ({
          label:    x.lable,
          value:    x.lable,
          lable:    x.lable,
          schema:   x.schema,
          projects: x.projects ?? [],
        })),
        licError: null,
        licData:  list[0]?.licData ?? null,
      }
    } catch {
      return { apps: [], licError: 'Could not load applications', licData: null }
    }
  }

  // ── login — mirrors Oracle login ──────────────────────────────────────────
  login = async (
    appname:  string,
    username: string,
    password: string,
    _type?:   number,       // kept for API compatibility — not used with PG backend
  ): Promise<boolean | string | { mfa: { app: string; username: string; stage: 'setup' | 'verify'; mfaToken: string } }> => {
    try {
      const { data } = await loginApp(appname, username, password)

      // 2FA ("2FA for css-app" in css-admin → Users): password OK, the authenticator code
      // is still needed — the Login page shows the code step, then calls completeLogin()
      if (data.mfaRequired) {
        return { mfa: { app: appname, username: data.user?.username ?? username, stage: data.mfaStage, mfaToken: data.mfaToken } }
      }
      return await this.completeLogin(appname, data)
    } catch (err: any) {
      return err?.response?.data?.message || err?.message || 'Login failed'
    }
  }

  /** Everything after a verified login ({ token, user } from /login or /mfa/verify). */
  completeLogin = async (appname: string, data: any): Promise<boolean | string> => {
    try {
      // PG backend returns { token, user } on success; no data.data wrapper
      if (data.token) {
        this.appName     = appname
        this.currentUser = data.user.username
        this.isLogged    = true
        this.loginTime   = new Date()

        // Mirror Oracle: spread variables from login response
        this.variables = {
          ...(data.variables ?? {}),
          username:  data.user.username,
          userrole:  data.user.userrole,
          usergroup: data.user.usergroup,
          appname,
          // ── Permissions baked into JWT at login ────────────────────────────
          // Server resolves user.userrole → cssusergroups → cssuseraccess and
          // returns the union of allowed cssscreens names (or '*' for admin).
          // We hold this client-side so loadMenu() can filter defensively
          // even though the server already filters — belt-and-braces, and it
          // also lets future code gate buttons/actions inside a form by
          // checking against this set without an extra request.
          permissions: data.user.permissions ?? '*',
          groupKind:   data.user.groupKind   ?? 'admin',
          // ── Per-user flags from cssusers ───────────────────────────────────
          // Drive: captcha challenge (Login), post-login Parameter window
          // (application), session gating (loginsession), and SMS/OTP (sms).
          captcha:      data.user.captcha,
          sms:          data.user.sms,
          application:  data.user.application,
          loginsession: data.user.loginsession,
          skiplogincontrol: data.user.skiplogincontrol,
          pwdchgdt:     data.user.pwdchgdt,
          chat:         data.user.chat,
          chatbot:      data.user.chatbot,
          build:        data.user.build,    // 'T'/'F' — build access (designer)
          debug:        data.user.debug,    // 'T'/'F' — debug panel access
          // css-admin → Users → Default Page (e.g. form:dnpay) — Login opens it after sign-in
          defaultpage:  data.user.defaultpage ?? '',
        }

        // Mirror Oracle: persist token + appname
        sessionStorage.setItem('css-app-token',   data.token)
        sessionStorage.setItem('css-app-appname',  appname)
        localStorage.setItem('appName',            appname)

        this.isLoginSubject.next(true)

        await this.loadApplication()
        emit('onApplicationLoaded')

        return true
      }

      return data.message || 'Login failed'

    } catch (e: any) {
      return e.response?.data?.message || e.message || 'Login failed'
    }
  }

  private _stopNotifPoll = () => {
    if (this._notifTimer) { clearInterval(this._notifTimer); this._notifTimer = null }
    this._notifGen++                     // an answer still on its way belongs to the old session
    this.refreshNotifications = () => {}
  }

  // ── Mark a notification as read ───────────────────────────────────────────
  /** true when the server took it — callers remove the card only then */
  markNotificationRead = async (notificationId: number | string): Promise<boolean> => {
    try {
      // Use dedicated notification endpoint — handles all DB types
      const r = await apiInstance.put(`/api/notifications/${this.appName}/${notificationId}/read`)
      if (r.data?.status === false) return false
      this.notificationTotal = Math.max(0, this.notificationTotal - 1)
      return true
    } catch { return false }
  }
  /** Mark EVERY pending notification read (not just the ones in the capped list), then re-poll */
  markAllNotificationsRead = async (): Promise<boolean> => {
    try {
      const r = await apiInstance.put(`/api/notifications/${this.appName}/read-all`)
      if (r.data?.status === false) return false
      this.notificationTotal = 0
      this.refreshNotifications()
      return true
    } catch { return false }
  }

  // ── logout — mirrors Oracle logout ────────────────────────────────────────
  logout = (): boolean => {
    this._stopNotifPoll()
    sessionStorage.removeItem('css-app-token')
    sessionStorage.removeItem('css-app-appname')
    localStorage.removeItem('appName')

    this.isLogged    = false
    this.appName     = ''
    this.currentUser = undefined
    this.variables   = {}
    this.menuList    = []
    this.rawMenu     = []
    this.currentPage = undefined

    this._eventDispose.forEach(d => d())
    this._eventDispose = []

    this.isLoginSubject.next(false)
    this.menuSubject.next([])
    this.notificationSubject.next([])
    this.latestNotifications = []
    this.notificationTotal = 0
    return true
  }

  // ── onLoad — mirrors Oracle onLoad ────────────────────────────────────────
  onLoad = (cb: () => void): void => {
    const dispose = on('onApplicationLoaded', cb)
    this._eventDispose.push(dispose)
  }

  // ── _loadAppFunctions — load and compile {appName}.cssjs ─────────────────
  // Fetches the app-level common function file and compiles all exported functions.
  // Normalises shorthand method syntax (Name(){}) → function Name(){} before eval.
  private _loadAppFunctions = async (): Promise<void> => {
  
    try {
      const res = await apiInstance.get(`/api/v3/app/cssjs/${this.appName}`)
     
      const code: string = res.data?.content ?? res.data ?? ''
      if (!code?.trim()) return

      // runQuery helper available inside app function bodies
      const runQuery = async (sql: string, params: Record<string, any> = {}) => {
        const r = await apiInstance.post(`/api/app-users/${this.appName}/query`, { sql, params })
        return r.data?.rows ?? r.data?.data ?? []
      }

      // _filter helper — find option by value/label in a datasource array
      const _filter = (dataSource: any[], matchValue: any): any | undefined => {
        if (!Array.isArray(dataSource) || matchValue == null) return undefined
        const target = String(matchValue)
        return dataSource.find((o: any) =>
          String(o.value ?? '') === target ||
          String(o.label ?? '').toLowerCase() === target.toLowerCase() ||
          Object.values(o).some((v: any) => String(v ?? '') === target)
        )
      }

      // Normalise shorthand method syntax: Name(){ } → function Name(){ }
      // IMPORTANT: must NOT rewrite JS control-flow keywords (if/for/while/catch etc.)
      // that happen to be followed by parentheses and a brace — e.g. `if (x) {`
      // would otherwise become `function if(x){` which is a syntax error.
      const JS_CONTROL_KEYWORDS = new Set([
        'if','else','for','while','do','switch','catch','with',
        'return','try','finally','typeof','instanceof','new','delete',
        'void','throw','break','continue','case','in','of','let','const','var',
      ])
      const normalised = code.replace(
        /^([ \t]*)(async\s+)?([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(\([^)]*\))\s*\{/gm,
        (_m: string, indent: string, asyncKw: string = '', name: string, args: string) => {
          const trimmed = _m.trimStart()
          if (/^(function|async\s+function|class|\/\/|\*|=>)/.test(trimmed)) return _m
          if (JS_CONTROL_KEYWORDS.has(name)) return _m   // ← don't rewrite if/for/while/etc.
          return `${indent}${asyncKw}function ${name}${args}{`
        }
      )

      // Collect all top-level function names from the normalised source.
      // NOTE: `new Function` creates its own scope — function declarations inside it
      // are LOCAL variables, NOT properties of `this` or any global object.
      // Object.getOwnPropertyNames(this) always returns [] for function declarations.
      // The only reliable way to export them is to list them by name in the return value.
      const fnNames = [
        ...normalised.matchAll(/^(?:[ \t]*)(?:async\s+)?function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/gm),
      ]
        .map((m: RegExpMatchArray) => m[1])
        .filter((n: string) => Boolean(n) && n !== 'anonymous')

      if (fnNames.length === 0) {
        console.log('[AppService] appFunctions: no top-level functions found in cssjs')
        return
      }

      // Build a single runner that declares all functions then returns them explicitly by name.
      const returnExpr = fnNames
        .map((n: string) => `"${n}": typeof ${n} === 'function' ? ${n} : undefined`)
        .join(', ')

      // eslint-disable-next-line no-new-func
      const runner = new Function('runQuery', '_filter', `${normalised}\nreturn {${returnExpr}}`)
      try {
        const result = runner(runQuery, _filter) ?? {}
        for (const [k, v] of Object.entries(result)) {
          if (typeof v === 'function') this.appFunctions[k] = v as (...args: any[]) => any
        }
      } catch (e2) {
        console.warn('[AppService] appFunctions compile/run error:', e2)
      }
      console.log('[AppService] appFunctions loaded:', Object.keys(this.appFunctions))
    } catch (e) {
      // cssjs file may not exist — not an error
      console.debug('[AppService] no app functions file found for', this.appName)
    }
  }

  // ── getScreenPerms — returns CRUD flags for a screen ─────────────────────
  getScreenPerms(screenName: string): { canNew: boolean; canView: boolean; canEdit: boolean; canDelete: boolean; canAll: boolean } | null {
    const perms = this.variables.permissions
    if (!Array.isArray(perms)) return null  // '*' or undefined → unrestricted
    const userroleNorm  = String(this.variables.userrole  ?? '').trim().toLowerCase()
    const usergroupNorm = String(this.variables.usergroup ?? '').trim().toLowerCase()
    if (userroleNorm === 'admin' || userroleNorm === 'default' ||
        usergroupNorm === 'admin' || usergroupNorm === 'default') return null
    const norm = (s: string) => {
      const t = s?.trim().toLowerCase() ?? ''
      // csspages stores forms as 'page{name}' and reports as 'rpt{name}'
      // schema.name has no prefix — strip it for matching
      if (t.startsWith('page')) return t.slice(4)
      if (t.startsWith('rpt'))  return t.slice(3)
      return t
    }
    const screenNorm = norm(screenName ?? '')
    const entry = (perms as any[]).find((p: any) => {
      const s = typeof p === 'string' ? p : p?.screen
      return norm(s ?? '') === screenNorm
    })
    if (!entry) return { canNew: false, canView: false, canEdit: false, canDelete: false, canAll: false }
    if (typeof entry === 'string') return { canNew: true, canView: true, canEdit: true, canDelete: true, canAll: true }
    return {
      canNew:    entry.canNew    !== false,
      canView:   entry.canView   !== false,
      canEdit:   entry.canEdit   !== false,
      canDelete: entry.canDelete !== false,
      canAll:    entry.canAll    !== false,
    }
  }

  // ── loadMenu — mirrors Oracle loadMenu ────────────────────────────────────
  loadMenu = async (): Promise<void> => {
    const data = await fetchMenu(this.appName)

    // Mirror Oracle session filter
    const usersessionlogin = this.variables.usersessionlogin
    // session_logout === '1' forces a 'Lock' state (overrides Open/None/Close) —
    // the menu then shows only the Logout Session (slogou) screen until completed.
    const session_status   = this.variables.session_logout === '1'
      ? 'Lock'
      : (this.variables.session_status ?? 'None')

    const sessionFiltered = data.filter((x: any) => {
      if (!usersessionlogin || usersessionlogin === 'No')
        return x.visible === 'T' && x.pagecat !== 'slogou' && x.pagecat !== 'slogin'
      if (session_status === 'Lock')  return false
      if (session_status === 'Open')  return x.visible === 'T' && x.pagecat !== 'slogin' && x.pagecat !== 'slogou'
      if (session_status === 'None')  return x.pagecat === 'slogin'
      if (session_status === 'Close') return x.pagecat === 'slogou'
      return false
    })

    // ── Permission filter (defensive) ─────────────────────────────────────
    // Server-side /menu already filters by JWT permissions, so this is a
    // belt-and-braces layer — runs only if we actually have a permission
    // set client-side. '*' (admin) and undefined both mean "no filter".
    // Users in the 'admin' or 'default' group are also treated as
    // unrestricted regardless of their permission array — matches the
    // server's login-resolution rule and protects against stale sessions.
    // Session-control screens (slogin/slogou) always pass through so users
    // can sign out even with restricted permissions.
    const perms = this.variables.permissions
    const userroleNorm  = String(this.variables.userrole  ?? '').trim().toLowerCase()
    const usergroupNorm = String(this.variables.usergroup ?? '').trim().toLowerCase()
    const isUnrestricted = userroleNorm === 'admin' || userroleNorm === 'default'
                        || usergroupNorm === 'admin' || usergroupNorm === 'default'
    let filtered = sessionFiltered
    if (Array.isArray(perms) && !isUnrestricted) {
      // Support both old string[] and new {screen,...}[] permission formats
      const allowed = new Set(perms.map((p: any) => typeof p === 'string' ? p : p?.screen).filter(Boolean))
      // Build ancestor set so a header isn't dropped just because it has no
      // direct permission entry — its descendants need it to render the tree
      const byName = new Map(sessionFiltered.map((r: any) => [(r.name || '').trim(), r]))
      const keep = new Set<string>()
      for (const screen of allowed) {
        let cur: any = byName.get(String(screen).trim())
        while (cur) {
          keep.add((cur.name || '').trim())
          const parent = (cur.parent ?? '').trim()
          if (!parent) break
          cur = byName.get(parent)
        }
      }
      filtered = sessionFiltered.filter((r: any) => {
        if (r.pagecat === 'slogin' || r.pagecat === 'slogou') return true
        return keep.has((r.name || '').trim())
      })
    }

    this.rawMenu  = filtered
    this.menuList = buildDataTree(filtered, null, 'name', 'parent')
    this.menuSubject.next(this.menuList)
  }

  // ── loadPageData — fetch + process a page WITHOUT side effects ────────────
  // Used for composite-page panes so loading one pane does not clobber the
  // global currentPage / pageSubject (which drive the main tab).
  loadPageData = async (name: string, type: 'screen' | 'report' = 'screen'): Promise<any> => {
    if (type === 'screen') {
      const raw  = await fetchPage(this.appName, name)
      return version_upgrade_to_1_7_0(raw)
    }
    // report
    const { data: listData } = await getReports(this.appName)
    const reports: any[] = listData?.reports ?? listData?.data ?? []

    const stub = reports.find((r: any) =>
      (r.rname ?? '').trim() === name.trim() ||
      (r.name  ?? '').trim() === name.trim()
    ) ?? null

    if (!stub) throw new Error(`Report "${name}" not found`)

    const { data: fullData } = await getReportData(this.appName, stub.iviewid)
    const raw = fullData?.data ?? stub

    const parseJ = (v: any, fb: any = []) => {
      if (Array.isArray(v) || (v && typeof v === 'object')) return v
      if (typeof v === 'string' && v.trim()) { try { return JSON.parse(v) } catch { return fb } }
      return fb
    }
    const props = parseJ(raw.props, {})
    return {
      iviewId:      raw.iviewid,
      rname:        (raw.rname ?? '').trim(),
      rcaption:     raw.rcaption ?? raw.caption ?? name,
      sqlData:      raw.sqldata  ?? raw.sqlData  ?? '',
      grandTotal:   raw.grandtotal  ?? raw.grandTotal  ?? false,
      // Σ Position (Report Properties). This object is built key by key, so the
      // key has to be listed here or the viewer never sees it. 'footer' is the
      // long-standing behaviour and the fallback for anything unrecognised.
      grandTotalPos: (props?.grandTotalPos ?? raw.grandTotalPos) === 'header' ? 'header' : 'footer',
      // Tree View (Report Properties) — key-by-key again, so it has to be listed
      treeLevelCol:     props?.treeLevelCol ?? raw.treeLevelCol ?? '',
      treeDefaultLevel: Number(props?.treeDefaultLevel ?? raw.treeDefaultLevel) || 0,
      hiddenCBox:   raw.hiddencbox  ?? raw.hiddenCBox  ?? false,
      rowHeight:    Number(raw.rowheight ?? raw.rowHeight ?? 24),
      loadFormData: raw.loadformdata ?? raw.loadFormData ?? '',
      paramData:    parseJ(raw.paramdata   ?? raw.paramData,   []),
      column:       parseJ(raw.columnname  ?? raw.column,      []),
      groups:       parseJ(raw.groupdata   ?? raw.groups,      []),
      actions:      parseJ(raw.actiondata  ?? raw.actions,     []),
      tasks:        parseJ(raw.taskdata    ?? raw.tasks,       []),
      summary:      parseJ(raw.summarydata ?? raw.summary,     []),
      pivot:        parseJ(raw.pivot       ?? props?.pivot,    []),
      subReports:   props?.subReports ?? (props?.subReport ? [props.subReport] : undefined),
      title1:       raw.title1 ?? props?.title1 ?? '',
      title2:       raw.title2 ?? props?.title2 ?? '',
      title3:       raw.title3 ?? props?.title3 ?? '',
      exportExcel:  props?.exportExcel  ?? false,
      showColumn:   props?.showColumn   ?? false,
      autoFitColumn: props?.autoFitColumn !== false,
      filterButton: props?.filterButton !== false,
      altRowColor:  props?.altRowColor  ?? false,
      exportMenu:   props?.exportMenu   ?? false,
      viewToggleHidden: props?.viewToggleHidden !== false,
      tableCardView: props?.tableCardView === 'card' ? 'card' : 'table',
      cardsPerRow:  Math.max(1, Math.min(6, Number(props?.cardsPerRow) || 1)),
      cardHideEmpty: props?.cardHideEmpty !== false,
      cardRowNo: props?.cardRowNo === true,
      cardCollapse: (['expanded','collapsed'].includes(props?.cardCollapse) ? props.cardCollapse : 'none') as 'none'|'expanded'|'collapsed',
      cardCollapseRow: props?.cardCollapseRow === true,
      cardsPerRowExpr: typeof props?.cardsPerRowExpr === 'string' ? props.cardsPerRowExpr : '',   // Card view: cards per row expression
      cardFullRowExpr: typeof props?.cardFullRowExpr === 'string' ? props.cardFullRowExpr : '',   // Card view: full-row card condition
      cardMergeExpr: typeof props?.cardMergeExpr === 'string' ? props.cardMergeExpr : '',         // Card view: merge records into one card
      cardTableRowExpr: typeof props?.cardTableRowExpr === 'string' ? props.cardTableRowExpr : '',   // Card view: records shown as normal table rows
      cardTableCaptions: typeof props?.cardTableCaptions === 'string' ? props.cardTableCaptions : '',   // Card view: header text of those tables
      cardMergeDir: (props?.cardMergeDir === 'column' ? 'column' : 'row') as 'row' | 'column',     // merged records: one below the other / side by side
      cardIndicatorValue:   typeof props?.cardIndicatorValue  === 'string' ? props.cardIndicatorValue  : '',   // Card/Table indicator: filled-amount expression
      cardIndicatorMax:     typeof props?.cardIndicatorMax    === 'string' ? props.cardIndicatorMax    : '',   // Card/Table indicator: max/total expression
      cardIndicatorColor:   typeof props?.cardIndicatorColor  === 'string' ? props.cardIndicatorColor  : '',   // Card/Table indicator: filled colour
      cardIndicatorBgColor: typeof props?.cardIndicatorBgColor=== 'string' ? props.cardIndicatorBgColor: '',   // Card/Table indicator: balance colour
      cardIndicatorWidth:   Math.max(2, Math.min(20, Number(props?.cardIndicatorWidth) || 6)),                 // Table indicator column width px (2–20, default 6)
      rowColorRules:        Array.isArray(props?.rowColorRules)
        ? props.rowColorRules.filter((r: any) => typeof r?.condition === 'string' && typeof r?.color === 'string')
            .map((r: any) => ({ condition: r.condition.trim(), color: r.color.trim() }))
        : [],
      paramColumn:  (Number(props?.paramColumn) || 0) as 0|1|2|3|4,
      pagination:   props?.pagination   ?? false,
      perPageCount: ([10,20,50,100].includes(Number(props?.perPageCount)) ? Number(props?.perPageCount) : 20) as 10|20|50|100,
      eachPageCall: props?.eachPageCall ?? false,
      grouping:     props?.grouping     ?? false,
      print:        props?.print        ?? false,
      defaultCollapse: props?.defaultCollapse ?? false,
      paraminheader: props?.paraminheader ?? false,
      paramheaderlayout: (props?.paramheaderlayout === 'top' ? 'top' : 'left') as 'left' | 'top',
      paramApplyHidden: props?.paramApplyHidden === true,
      columnSearch:   props?.columnSearch !== false,
      gridLine:       props?.gridLine !== false,
      freezeRowExpr: typeof props?.freezeRowExpr === 'string' ? props.freezeRowExpr : '',   // Table: rows fixed under the header
      showPivotChart: props?.showPivotChart !== false,
      showPivot:      props?.showPivot === undefined ? undefined : props.showPivot !== false,
      showChart:      props?.showChart === undefined ? undefined : props.showChart !== false,
      pivotUserConfig: props?.pivotUserConfig !== false,
      chartUserConfig: props?.chartUserConfig !== false,
      defaultView:    (props?.defaultView === 'pivot' || props?.defaultView === 'chart' ? props.defaultView : 'table') as 'table'|'pivot'|'chart',
      chartConfig:    props?.chartConfig ?? {},
      pivotViews:     Array.isArray(props?.pivotViews) && props.pivotViews.length ? props.pivotViews : undefined,
      chartViews:     Array.isArray(props?.chartViews) && props.chartViews.length ? props.chartViews : undefined,
      pivotViewsMode: props?.pivotViewsMode === 'tabs' ? 'tabs' : 'dropdown',
      chartViewsMode: props?.chartViewsMode === 'tabs' ? 'tabs' : 'dropdown',
      viewSwitch:     props?.viewSwitch === 'tabs' || props?.viewSwitch === 'onebyone' ? props.viewSwitch : 'default',
      _pageType:    'Report',
    }
  }

  // ── loadPage — loads a page and updates the global current page ────────────
  loadPage = async (name: string, type: 'screen' | 'report' = 'screen'): Promise<any> => {
    const page = await this.loadPageData(name, type)
    this.currentPage = page
    this.pageSubject.next({ type, page })
    // Track active page in cssconnections (best-effort, don't block navigation)
    if (this.appName && name) {
      const caption = page?.caption || page?.rcaption || name
      apiInstance.post(`/api/app-users/${this.appName}/activepage`, { page: caption }).catch(() => {})
    }
    return page
  }

  /** Result of the last Startup SQL run (for diagnostics). */
  startupSqlResult: { status: boolean; ran: number; total: number; error?: string } | null = null
  /** Ask the server to run the application's saved Startup SQL (the browser never sends SQL). */
  runStartupSql = async (props: any): Promise<void> => {
    this.startupSqlResult = null
    if (!props || props.startupSqlEnabled === false || !String(props.startupSql ?? '').trim()) return
    try {
      const { data } = await apiInstance.post(`/api/app-users/${this.appName}/startup-sql`, {})
      this.startupSqlResult = data
      if (data && data.status === false) {
        console.warn('[Startup SQL]', data.error || data.message)
        toast.error(`Startup SQL: ${data.error || data.message}`, { duration: 8000 })
      }
    } catch (e: any) {
      const d = e?.response?.data
      this.startupSqlResult = { status: false, ran: 0, total: 0, error: d?.message || e?.message }
      console.warn('[Startup SQL]', this.startupSqlResult.error)
      toast.error(`Startup SQL: ${this.startupSqlResult.error}`, { duration: 8000 })
    }
  }

  // ── loadApplication — mirrors Oracle loadApplication ─────────────────────
  loadApplication = async (): Promise<void> => {
    const props = await fetchApplication(this.appName)
    // Startup SQL (css-dev → Settings → Application Parameters → Startup SQL) runs BEFORE the
    // parameters / variables. appProperties is published only afterwards, so the Parameter
    // window (Home watches appProperties) cannot start before the script has finished.
    await this.runStartupSql(props)
    this.appProperties = props

    // ── Start notification polling if enabled ─────────────────────────────────
    this._stopNotifPoll()
    // same rule as the bell / dashboard tile: on unless App Settings turns it off
    // (truthy-only meant an app with the setting unset showed the bell but never polled)
    if (this.appProperties?.others?.notifications !== false) {
      const cfg      = this.profile?.notificationsConfig || {}
      const interval = cfg.checkInterval || 30000
      const maxRows  = cfg.maxNotifications || 5
      // baseQuery removed — dedicated /api/notifications/:app endpoint handles all DB types

      // Request browser notification permission
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission()
      }

      // "New" = a higher notification_id than any seen before. A row merely sliding into the
      // capped list (after another was read) is old and must not pop a desktop notice.
      let maxSeenId = -Infinity
      let firstPoll = true
      const gen = this._notifGen
      const appAtStart = this.appName

      const showBrowserNotif = (row: any) => {
        if (!('Notification' in window) || Notification.permission !== 'granted') return
        // Only show when app is not the focused tab
        if (!document.hidden && document.hasFocus()) return
        const icon = row.imgpath || '/app/clogo.png'
        try {
          const n = new Notification(row.title || 'Notification', {
            body: row.message || '',
            icon,
            badge: icon,
            tag:   `css-notif-${row.id}`,   // deduplicate same notification
          })
          n.onclick = () => { window.focus(); n.close() }
        } catch { /* some browsers block non-https */ }
      }

      const poll = async () => {
        try {
          // Dedicated notification endpoint handles all DB types (PG/Oracle/MSSQL/MySQL)
          const res = await apiInstance.get(`/api/notifications/${appAtStart}?limit=${maxRows}`)
          // logged out / switched app while this was in flight → not ours any more
          if (gen !== this._notifGen || appAtStart !== this.appName) return
          const rows = (res.data?.rows ?? []).slice(0, maxRows)
          this.notificationTotal = Number(res.data?.total ?? rows.length) || 0
          this.latestNotifications = rows
          this.notificationSubject.next(rows)

          const idOf = (r: any) => Number(r.id ?? r.notification_id)
          if (!firstPoll) for (const row of rows) if (idOf(row) > maxSeenId) showBrowserNotif(row)
          firstPoll = false
          for (const row of rows) { const n = idOf(row); if (isFinite(n) && n > maxSeenId) maxSeenId = n }
        } catch { /* silent */ }
      }
      poll()
      this._notifTimer = setInterval(poll, interval)
      this.refreshNotifications = () => { if (gen === this._notifGen) void poll() }
    }

    // Mirror Oracle: inject parameters into variables (initialise to null first, then set value-type ones)
    this.appProperties.parameters?.forEach((d: any) => {
      this.variables[d.name] = null
    })
    // Set valueType:'value' parameters directly (static values — no SQL needed)
    this.appProperties.parameters?.forEach((d: any) => {
      const vt = (d.valueType ?? '').toLowerCase()
      if ((vt === 'value' || vt === 'static') && d.value !== undefined && d.value !== null) {
        this.variables[d.name] = d.value
      }
    })

    // Resolve valueType:'query' parameters by executing their SQL against the app
    // e.g. login_company → SELECT companyname FROM company WHERE ... = :username
    const queryParams = (this.appProperties.parameters ?? []).filter(
      (d: any) => (d.valueType === 'query' || d.valueType === 'sql') && d.value?.trim?.()
    )
    // Resolve valueType:'query' parameters by executing their SQL against the app.
    // Run sequentially (not parallel) so params that depend on each other resolve in order.
    // e.g. login_stateid needs :login_state which must resolve before login_stateid runs.
    // Multi-pass: run up to 3 passes so chains of dependencies all resolve.
    if (queryParams.length) {
      const unresolved = new Set(queryParams.map((d: any) => d.name))
      for (let pass = 0; pass < 3 && unresolved.size > 0; pass++) {
        for (const d of queryParams) {
          const paramName = d.name
          if (!unresolved.has(paramName)) continue
          try {
            // fill {name} tokens (e.g. {username}_company_list) exactly like the Parameter window
            const sql = textFormat(d.value.trim().replace(/;+$/, ''), this.variables)
            // Extract param names from SQL and check if all are resolved
            const sqlParams = (sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
              .map((m: string) => m.slice(1))
            const snapshot = { ...this.variables }
            // Skip if any required param is still null/undefined — defer to next pass
            const hasUnresolved = sqlParams.some(
              (p: string) => snapshot[p] === null || snapshot[p] === undefined
            )
            if (hasUnresolved && pass < 2) continue   // retry in next pass
            const res = await apiInstance.post(
              `/api/app-users/${this.appName}/query`,
              { sql, params: snapshot }
            )
            const rows: any[] = res.data?.rows ?? []
            if (rows.length > 0) {
              const firstCol = Object.keys(rows[0])[0]
              this.variables[paramName] = rows[0][firstCol]
              unresolved.delete(paramName)
            } else {
              unresolved.delete(paramName)   // no rows — resolved (to null)
            }
          } catch (e) {
            console.warn(`[AppService] parameter "${paramName}" resolve failed:`, e)
            unresolved.delete(paramName)
          }
        }
      }
    }

    // Mirror Oracle: userFunctions.runQuery
    this.userFunctions.runQuery = (sql: string, params?: Record<string, any>): Promise<any[]> => {
      return apiInstance
        .post(`/api/app-users/${this.appName}/execute-sql`, { sql, params: params ?? {} })
        .then(res => res.data?.data?.metaData ?? [])
    }

    // Load and compile app-level common functions from {appName}.cssjs
    // These become available in every form's event scope alongside form-specific functions.
    await this._loadAppFunctions()

    // Init DPDP audit service with current user context
    // Only enable if application-level dpdpEnabled flag is set in Security settings
    const dpdpOn = this.appProperties?.others?.dpdpEnabled ?? false
    dpdpService.init(String(this.variables.appname ?? ''), String(this.variables.username ?? ''), dpdpOn)

    await this.loadMenu()
  }

  // ── Session helpers — mirrors Oracle sessionLogin / sessionLogout ──────────
  sessionLogin  = async () => { this.variables.session_status = 'Open';  await this.loadMenu() }
  sessionLogout = ()        => { this.variables.session_status = 'Close'; this.logout() }
  sessionStatus = ()        => this.variables.session_status as string | undefined

  // ── Observable helpers — mirror Oracle exactly ────────────────────────────
  onChange      = () => this.menuSubject.asObservable()
  onMenuChange  = () => this.menuSubject.asObservable()
  onPageChange  = () => this.pageSubject.asObservable()
  onSelectMenu  = () => this.activeMenu.asObservable()
  onLogin       = () => this.isLoginSubject.asObservable()
  onLogOut      = () => this.isLoginSubject.asObservable()
  changeMenu    = (value: any) => this.activeMenu.next(value)
  getMenu       = () => this.menuList
  savePage      = (_data: any) => { /* placeholder */ }

  // ── enableAutoLogout — mirrors Oracle enableAutoLogout ────────────────────
  enableAutoLogout = (timeMs: number) => {
    const WARN_BEFORE = 5 * 60 * 1000   // warn 5 min before
    setTimeout(() => {
      let timeLeft = Math.min(Math.round(timeMs / 1000), 5 * 60)
      const t = setInterval(() => {
        timeLeft -= 1
        emit('autoLogoutWarning', timeLeft)
        if (timeLeft <= 0) {
          clearInterval(t)
          setTimeout(() => this.logout(), 1500)
        }
      }, 1000)
    }, timeMs - WARN_BEFORE)
  }

  // ── restoreSession — re-hydrate on page refresh ───────────────────────────
  // The persisted login (auth store: token, user = { username, ...variables }, app)
  // survives F5, but this service starts empty — without this, Home asked for
  // /api/app-users//menu and showed "No pages available".
  // Replays what completeLogin set up; Home then shows the Parameter window / menu.
  restoreSession = async (stored?: { token?: string | null; user?: any; app?: string | null }): Promise<boolean> => {
    const token   = sessionStorage.getItem('css-app-token') || stored?.token || null
    const appname = sessionStorage.getItem('css-app-appname') || stored?.app || localStorage.getItem('appName') || null
    if (!token || !appname) return false
    const user = stored?.user ?? {}
    this.appName     = appname
    this.currentUser = user.username
    this.isLogged    = true
    this.loginTime   = new Date()
    this.variables   = { ...user, appname }
    sessionStorage.setItem('css-app-token',   token)
    sessionStorage.setItem('css-app-appname', appname)
    localStorage.setItem('appName',           appname)
    this.isLoginSubject.next(true)
    await this.loadApplication()
    emit('onApplicationLoaded')
    return true
  }

  // ── openApp — opens a form tab by pageName, optionally pre-loading a record ──
  // Set by Home.tsx so FormService/CSSSelect can trigger navigation.
  openApp: ((pageName: string, recId?: number) => void) | null = null

  // ── alert — mirrors Oracle alert ──────────────────────────────────────────
  alert(msg: string) { alert(msg) }

  getAppURI = () => `/${this.appName}`
}

// ── Singleton — mirrors Oracle export const appService = new AppService()



export const appService = new AppService()