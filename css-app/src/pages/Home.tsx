import React, { useState, useEffect, useCallback, useLayoutEffect, useRef, useMemo, createContext, useContext, startTransition } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useLocation } from 'react-router-dom'
import toast from 'react-hot-toast'
import MfaStep, { type MfaChallenge } from './login/MfaStep'
import { useAuthStore } from '../store/auth'
import { useAppService, useMenu } from '../services/AppServiceContext'
import { logoutApp, checkSession, apiInstance, csrfHeader } from '../api'
import { on } from '../services/eventBus'
import CSSLogo from '../components/CSSLogo'
import { APP_VERSION_SHORT } from '../version'
import FormPreview from '../form/FormPreview'
import { applyGridHeadVars } from '../form/layout/themeTokens'
import AppParameterModal from '../components/AppParameterModal'
import ChatPanel from '../components/ChatPanel'
import ChatbotPanel from '../components/ChatbotPanel'
import UserMenu from '../components/UserMenu'
import ConfirmDialog from '../components/ConfirmDialog'
import ChangePasswordDialog from '../components/ChangePasswordDialog'
import ReportViewer, { type LinkClickInfo } from './ReportViewer'
import CompositePage from './CompositePage'
import AIAgent from './AIAgent'
import DashboardViewer from './DashboardViewer'
import CViewViewer from './cview'
import PrivacyNoticePanel from '../components/PrivacyNoticePanel'
import { NexGenWord, PRODUCT_TAGLINE } from './login/brand'
import Calculator from '../components/Calculator'

// ── Types ─────────────────────────────────────────────────────────────────────
export interface MenuItem {
  name: string
  caption: string
  visible: string
  type: 'h' | 'p'
  orientation?: string
  icon?: string | null
  pagetype: string
  pagecat: string
  parent: string | null
  pageord: number
  levelno: number
  url: string
  pagedata?: string | null
  children?: MenuItem[]
}

interface PageTab {
  id: string; pageName: string; caption: string; pagetype: string
  page: any | null; loading: boolean
  lcate?: string                    // 'open' | 'load' — from colLink
  linkParams?: Record<string, any>  // map field values passed when opening via link
  loadKey?: string                  // changes when report link reloads record into existing tab
  draft?: Record<string, any>       // in-memory draft values saved when switching tabs
}

// ── Icons ─────────────────────────────────────────────────────────────────────
function PageIcon({ pagetype }: { pagetype: string }) {
  return <MenuIconBox><PageIconInner pagetype={pagetype} /></MenuIconBox>
}

function PageIconInner({ pagetype }: { pagetype: string }) {
  if (pagetype === 'Dashboard') return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/>
      <rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>
    </svg>
  )
  if (pagetype === 'cView') return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10"/><path d="M8 12h8M12 8l4 4-4 4"/>
    </svg>
  )
  if (pagetype === 'Composite') return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <line x1="3" y1="9" x2="21" y2="9" /><line x1="12" y1="9" x2="12" y2="21" />
    </svg>
  )
  if (pagetype === 'View' || pagetype === 'Report') return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <line x1="8" y1="21" x2="16" y2="21" /><line x1="12" y1="17" x2="12" y2="21" />
    </svg>
  )
}

// ── Named menu icon paths (kept in sync with css-dev MENU_ICONS) ──────────────
const MENU_ICON_PATHS: Record<string, string> = {
  // Business Core
  'chart-bar':    'M3 3v18h18M9 17V9m4 8V5m4 12v-4',
  'trending-up':  'M22 7 13.5 15.5l-5-5L2 17m20-10h-6m6 0v6',
  'pie-chart':    'M21.21 15.89A10 10 0 1 1 8 2.83M22 12A10 10 0 0 0 12 2v10z',
  'activity':     'M22 12h-4l-3 9L9 3l-3 9H2',
  // Sales & Purchase
  'shopping-cart':'M9 22a1 1 0 1 0 0-2 1 1 0 0 0 0 2zm11 0a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6',
  'shopping-bag': 'M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0',
  'package':      'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.27 6.96 12 12.01l8.73-5.05M12 22.08V12',
  'tag':          'M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82zM7 7h.01',
  'percent':      'M19 5 5 19M9 6.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm7 11a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  // Finance & Payments
  'rupee':        'M6 3h12M6 8h12m-7 13L6 8m5 13 7-13',
  'credit-card':  'M1 4h22v16H1zM1 10h22',
  'dollar-sign':  'M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6',
  'landmark':     'M3 22h18M6 18V11M10 18V11M14 18V11M18 18V11M12 2 2 7h20z',
  'receipt':      'M4 2h16a2 2 0 0 1 2 2v18l-3-2-2 2-2-2-2 2-2-2-3 2V4a2 2 0 0 1 2-2zM8 10h8M8 14h4',
  // Inventory & Warehouse
  'box':          'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zm-10-9.31L12 5.5l1 1.19M12 22.08V12m9-5.08L12 12 3 6.92',
  'warehouse':    'M3 9.5V21h18V9.5M1 9l11-7 11 7M9 21V12h6v9',
  'barcode':      'M3 5v14M7 5v14M11 5v14M15 5v14M19 5v14M21 5v14M1 5v14',
  // Production & Supply Chain
  'factory':      'M2 20h20M4 20V10l4-4 4 4V8l4-4 4 4v12M10 20v-4h4v4',
  'truck':        'M1 3h15v13H1zm15 5h4l3 3v5h-7V8zM5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm13 0a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  'ship':         'M2 21c.6.5 1.2 1 2.5 1C7 22 7 20 9.5 20c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1M19.38 20A11.6 11.6 0 0 0 21 14l-1-1h-4l-2-4H6L4 14H2a11.6 11.6 0 0 0 1.62 6',
  'scissors':     'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm0 0L20 4M6 9l14 10M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm0 0l14-6',
  // HR & Admin
  'users':        'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm14 10v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  'user-check':   'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm5 3 2 2 4-4',
  'briefcase':    'M20 7H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2zM16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2M12 12v4M10 14h4',
  'award':        'M12 15a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm0 0v2m-4 4h8M8.21 13.89 7 23l5-3 5 3-1.21-9.12',
  // Documents & Communication
  'file-text':    'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm0 0v6h6M16 13H8m8 4H8m2-8H8',
  'clipboard':    'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm-1 9h8m-8 4h5',
  'mail':         'M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2zm0 0l8 8 8-8',
  'message-circle': 'M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z',
  'printer':      'M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z',
  // System & Settings
  'settings':     'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm0 0v3m0-12V3m9 9h-3M6 12H3m15.36 6.36-2.12-2.12M7.76 7.76 5.64 5.64m12.72 0-2.12 2.12M7.76 16.24l-2.12 2.12',
  'shield':       'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  'key':          'M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4',
  'lock':         'M19 11H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2zM7 11V7a5 5 0 0 1 10 0v4',
  'tool':         'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z',
  'layers':       'M12 2 2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  'database':     'M12 2a9 3 0 1 0 0 6 9 3 0 0 0 0-6zM3 5v4c0 1.66 4.03 3 9 3s9-1.34 9-3V5M3 13v4c0 1.66 4.03 3 9 3s9-1.34 9-3v-4',
  'server':       'M2 3h20v6H2zM2 15h20v6H2zM6 7h.01M6 19h.01',
  // General / Navigation
  'home':         'M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M9 22V12h6v10',
  'globe':        'M12 22A10 10 0 1 0 12 2a10 10 0 0 0 0 20zm0 0c2.76 0 5-4.48 5-10S14.76 2 12 2 7 6.48 7 12s2.24 10 5 10zm-10-10h20',
  'calendar':     'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2z',
  'bell':         'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0',
  'search':       'M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z',
  'map-pin':      'M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0zM12 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  'phone':        'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z',
  // Garment Industry
  'ruler':        'M18 8h2M14 8h2M10 8h2M6 8h2M5 3H3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h2m14-18h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-2M5 3v18M19 3v18',
  'layout':       'M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM3 9h18M9 21V9',
  'git-branch':   'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm0 0v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm0 0c0-4 6-8 12-6',
  'yarn':         'M12 2a10 10 0 1 0 0 20A10 10 0 0 0 12 2zm0 0c2 4 2 8 0 12m0-12c-2 4-2 8 0 12M2 12c4-2 8-2 12 0M2 12c4 2 8 2 12 0',
  'fabric':       'M3 3h4v4H3zm7 0h4v4h-4zm7 0h4v4h-4zM3 10h4v4H3zm7 0h4v4h-4zm7 0h4v4h-4zM3 17h4v4H3zm7 0h4v4h-4zm7 0h4v4h-4z',
  'knitting':     'M4 2c0 6 4 10 4 10S4 16 4 22M20 2c0 6-4 10-4 10s4 4 4 10M8 12h8M6 6h12M6 18h12',
  'approval':     'M22 11.08V12a10 10 0 1 1-5.93-9.14M22 4 12 14.01l-3-3',
  // Asset Management
  'vehicle':      'M1 3h15v13H1zm15 5h4l3 3v5h-7V8zM5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm13 0a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  'building':     'M3 21h18M3 7v14M21 7v14M6 3h12a2 2 0 0 1 2 2v2H4V5a2 2 0 0 1 2-2zM9 21v-6h6v6M9 10h.01M15 10h.01M9 14h.01M15 14h.01',
  'computer':     'M20 3H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM2 18h20M8 21h8',
  'monitor':      'M20 3H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1zM8 21h8m-4-5v5',
  'tool-box':     'M20 7H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2zM16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2M12 12v4M10 14h4',
  // Payroll & HRM
  'user-dollar':  'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm7 1v6m-2-2h4m-2-4v.01',
  'clock':        'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-14v4l3 3',
  'calendar-check':'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2zm5-5 2 2 4-4',
  'user-group':   'M17 20h5v-2a3 3 0 0 0-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 0 1 5.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 0 1 9.288 0M15 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  // Accounts
  'book-open':    'M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2zm20 0h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z',
  'journal':      'M4 2h14l2 2v18l-2 2H4l-2-2V4zm0 0v20M8 6h8M8 10h8M8 14h5',
  'calculator':   'M4 2h16a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM8 6h8M8 10h2m4 0h2M8 14h2m4 0h2M8 18h2m4 0h2',
  'balance':      'M12 3v18M3 6l9 3 9-3M5 12H3m18 0h-2M5 18H3m18 0h-2',
  // Garment Specific
  'sewing':       'M12 2a10 10 0 1 0 0 20A10 10 0 0 0 12 2zM8 12h8M12 8v8',
  'thread':       'M5 12c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7M5 12H2m20 0h-3M12 5V2m0 20v-3',
  'cut':          'M20 4l-8 8M20 4H15m5 0v5M6.343 6.343a8 8 0 1 0 11.314 11.314M6.343 6.343 4 4m2.343 2.343L4 9',
  'hanger':       'M12 4a2 2 0 0 1 2 2c0 .75-.5 1.5-1 2L3 18h18L11 8c-.5-.5-1-1.25-1-2a2 2 0 0 1 2-2z',
}

// Emoji typed as a menu icon → the matching line icon, so every menu row uses one icon style.
// An emoji with no match still renders, but inside the same fixed-width box (see MenuIconBox).
const EMOJI_TO_ICON: Record<string, string> = {
  '📊': 'chart-bar', '📈': 'trending-up', '📉': 'activity', '🥧': 'pie-chart',
  '🛠️': 'tool', '🛠': 'tool', '🔧': 'tool', '⚙️': 'settings', '⚙': 'settings',
  '🧵': 'thread', '🧶': 'yarn', '➰': 'knitting', '🪡': 'sewing', '🧻': 'fabric', '👕': 'hanger', '👗': 'hanger',
  '✂️': 'scissors', '✂': 'scissors', '👍': 'approval', '✅': 'approval', '✔️': 'approval',
  '🛒': 'shopping-cart', '🛍️': 'shopping-bag', '📦': 'package', '🏷️': 'tag', '💰': 'dollar-sign', '💵': 'dollar-sign',
  '₹': 'rupee', '💳': 'credit-card', '🏦': 'landmark', '🧾': 'receipt', '🏭': 'factory', '🚚': 'truck', '🚢': 'ship',
  '👥': 'users', '👤': 'user-check', '💼': 'briefcase', '📄': 'file-text', '📋': 'clipboard', '📝': 'clipboard',
  '✉️': 'mail', '📧': 'mail', '🖨️': 'printer', '🔒': 'lock', '🔑': 'key', '🛡️': 'shield', '🗄️': 'database',
  '🏠': 'home', '🌐': 'globe', '📅': 'calendar', '📆': 'calendar', '🔔': 'bell', '🔍': 'search', '📍': 'map-pin',
  '📞': 'phone', '📏': 'ruler', '🏢': 'building', '💻': 'computer', '🖥️': 'monitor', '⏰': 'clock', '🕒': 'clock',
  '📖': 'book-open', '📒': 'journal', '🧮': 'calculator', '⚖️': 'balance',
}

/** Every menu icon sits in the same 16px box, so labels line up whatever the icon is. */
function MenuIconBox({ children }: { children: React.ReactNode }) {
  return (
    <span style={{ width: 16, height: 16, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1 }}>
      {children}
    </span>
  )
}

function FolderIcon(props: { open?: boolean; icon?: string | null; size?: number; color?: string }) {
  return <MenuIconBox><FolderIconInner {...props} /></MenuIconBox>
}

function FolderIconInner({ open = false, icon, size = 13, color }: { open?: boolean; icon?: string | null; size?: number; color?: string }) {
  const named = icon ? (MENU_ICON_PATHS[icon] ? icon : EMOJI_TO_ICON[icon.trim()]) : null
  const iconPath = named ? MENU_ICON_PATHS[named] : null
  if (iconPath) {
    // Named SVG icon
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
        stroke={color || 'currentColor'} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d={iconPath} />
      </svg>
    )
  }
  if (icon && icon.trim().length > 0) {
    // Custom text / emoji / symbol (e.g. ₹ 🏠 $ ★)
    return (
      <span style={{ fontSize: size, lineHeight: 1, color: color || 'currentColor', display: 'inline-flex', alignItems: 'center' }}>
        {icon}
      </span>
    )
  }
  // Default folder SVG — open folder vs closed folder
  if (open) {
    // Open folder: top flap raised, interior visible
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
        stroke={color || 'currentColor'} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 19a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v1" />
        <path d="M5 19h14a2 2 0 0 0 1.84-2.75L18 9H5v10z" />
      </svg>
    )
  }
  // Closed folder
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke={color || 'currentColor'} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
    </svg>
  )
}

// ── Favourites: shared via context so menu leaves can show a star toggle ──────
const favKey = (item: MenuItem) => item.pagecat || item.name
const FavContext = createContext<{ favs: string[]; toggleFav: (key: string) => void } | null>(null)

function StarIcon({ filled, color }: { filled: boolean; color: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24"
      fill={filled ? color : 'none'} stroke={filled ? color : '#c7ccd4'}
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
    </svg>
  )
}

// ── FlyoutMenuItem ────────────────────────────────────────────────────────────
// Renders a list of sibling menu items where only ONE flyout is open at a time.
// Lifting "which sibling is open" to this level means clicking a sibling closes
// the previously-open one (fixes e.g. Common staying open when Product is clicked).
function FlyoutSiblings({ items, activePageName, onSelect, primary, depth = 0, closeAll, openLeft, horizontal, path = [], customTheme = false }: {
  items: MenuItem[]; activePageName: string | null
  onSelect: (item: MenuItem) => void; primary: string; depth?: number
  closeAll?: () => void
  /** the flyout these items live in opened leftwards — keep the cascade going that way */
  openLeft?: boolean
  /** top menu: this level is a row across the page, not a column down the side */
  horizontal?: boolean
  /** names of the items above this level, root first */
  path?: string[]
  customTheme?: boolean
}) {
  const [openName, setOpenName] = useState<string | null>(null)
  const closeLevel = useCallback(() => setOpenName(null), [])
  const closeAllLevels = useCallback(() => { setOpenName(null); closeAll?.() }, [closeAll])

  // Close this level's flyout whenever a menu opens somewhere else.
  //
  // The event carries the full path of the item being opened, root first. A
  // level keeps what it has open only when that item is on the path — i.e. it
  // is an ancestor of the new one — so the chain from the root down to the
  // click survives and every other branch shuts. Comparing a single name could
  // not do this: a level has no way to recognise its own grandchild.
  useEffect(() => {
    const handler = (e: Event) => {
      const p: string[] = (e as CustomEvent).detail?.path ?? []
      setOpenName(cur => (cur && p.includes(cur) ? cur : null))
    }
    window.addEventListener('css:closeFlyouts', handler)
    return () => window.removeEventListener('css:closeFlyouts', handler)
  }, [])
  return (
    <>
      {items.map((child, ci) => (
        <React.Fragment key={child.name}>
        {!horizontal && depth === 0 && startsScreenSection(items, ci) && <MenuSectionLabel text="Screens" />}
        <FlyoutMenuItem item={child}
          isLast={ci === items.length - 1}
          isOpen={openName === child.name}
          onToggle={name => setOpenName(prev => (prev === name ? null : name))}
          closeLevel={closeLevel}
          activePageName={activePageName} onSelect={onSelect}
          primary={primary} depth={depth} closeAll={closeAllLevels} openLeft={openLeft} horizontal={horizontal} path={path} customTheme={customTheme} />
        </React.Fragment>
      ))}
    </>
  )
}

/**
 * Where the menu switches from groups to plain screens for good: a screen right after a
 * group, with only screens after it. Menus that mix groups and screens throughout
 * (e.g. Accounts) get the label once at most, never between groups.
 */
function startsScreenSection(items: MenuItem[], i: number) {
  const isGroup = (m?: MenuItem) => (m?.children?.length ?? 0) > 0
  return i > 0 && !isGroup(items[i]) && isGroup(items[i - 1])
    && items.slice(i + 1).every(m => !isGroup(m))
}

function MenuSectionLabel({ text }: { text: string }) {
  return (
    <div style={{ padding: '12px 16px 4px', fontSize: 10.5, fontWeight: 700, letterSpacing: '.07em',
      color: '#9ca3af', textTransform: 'uppercase' }}>
      {text}
    </div>
  )
}

// Renders sidebar items with click-flyout cascade (like the old Oracle-style menu).
// Open state is CONTROLLED by the parent FlyoutSiblings so siblings are exclusive.
function FlyoutMenuItem({ item, activePageName, onSelect, primary, depth = 0, closeAll, isOpen, onToggle, closeLevel, openLeft, horizontal, path = [], customTheme = false, isLast = false }: {
  item: MenuItem; activePageName: string | null
  onSelect: (item: MenuItem) => void; primary: string; depth?: number
  closeAll?: () => void
  isOpen?: boolean
  onToggle?: (name: string) => void
  closeLevel?: () => void
  /** the menu this item sits in opened leftwards — its own submenu follows */
  openLeft?: boolean
  /** top menu: this item sits in the horizontal bar, so its flyout drops below it */
  horizontal?: boolean
  /** names of the items above this one, root first */
  path?: string[]
  customTheme?: boolean
  /** last of its siblings — no separator line under it */
  isLast?: boolean
}) {
  const hasChildren = (item.children?.length ?? 0) > 0
  const open = !!isOpen
  // A hairline under each first-level sidebar entry, so the top-level groups read as a
  // list. Only in the side menu (the top bar has its own underline) and not under the
  // last entry, which would look like an unfinished row.
  const rootLine = (!horizontal && depth === 0 && !isLast)
    ? { borderBottom: `1px solid ${customTheme ? primary + '1f' : '#eef0f3'}` }
    : null
  const [accordionOpen, setAccordionOpen] = useState(false)
  const [popupPos, setPopupPos] = useState({ top: 0, left: 0 })
  const itemRef = useRef<HTMLDivElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const flippedRef = useRef(false)      // which way this flyout opened, for its children

  /**
   * Where the flyout goes. It opens to the right of its item by default, and
   * flips to the left when there is not enough room — which is what happens to
   * every submenu once the menu is moved to the right-hand edge. The top is
   * pulled up when a long submenu would run off the bottom.
   */
  const placePopup = useCallback(() => {
    const el = itemRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const pw = popupRef.current?.offsetWidth  || 240
    const ph = popupRef.current?.offsetHeight || 0
    const GAP = 2, EDGE = 4
    let left: number, top: number, goLeft: boolean
    if (horizontal) {
      // Top menu: the first level drops straight down from its item, and is
      // pulled back inside when a long caption sits near the right edge.
      left = r.left
      goLeft = left + pw > window.innerWidth - EDGE
      if (goLeft) left = r.right - pw                 // right-align under the item
      if (left + pw > window.innerWidth - EDGE) left = window.innerWidth - pw - EDGE
      if (left < EDGE) left = EDGE
      top = r.bottom + GAP
      goLeft = false        // right-aligning under a bar item says nothing about the cascade
    } else {
      // Once a cascade has turned left it keeps going left, so a deeper submenu
      // does not double back over the menu it came from.
      goLeft = !!openLeft || r.right + GAP + pw > window.innerWidth - EDGE
      if (goLeft && r.left - pw - GAP < EDGE) goLeft = false   // no room that way after all
      left = goLeft ? r.left - pw - GAP : r.right + GAP
      if (left + pw > window.innerWidth - EDGE) left = window.innerWidth - pw - EDGE
      if (left < EDGE) left = EDGE                              // narrower than the window — pin it
      top = r.top
    }
    if (ph && top + ph > window.innerHeight - EDGE) top = Math.max(EDGE, window.innerHeight - ph - EDGE)
    flippedRef.current = goLeft
    setPopupPos(prev => (prev.top === top && prev.left === left ? prev : { top, left }))
  }, [openLeft, horizontal])
  const isActive = item.pagecat === activePageName || item.name === activePageName
  const fav = useContext(FavContext)
  const isFav = !!fav?.favs.includes(favKey(item))

  // Position the flyout when it opens — layout effect runs before paint (no flash).
  // The popup is in the DOM by now, so its real width decides which side it takes.
  useLayoutEffect(() => {
    if (!open) return
    placePopup()
    const onMove = () => placePopup()
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    return () => {
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onMove, true)
    }
  }, [open, placePopup])

  // Close this level on any click outside the menu (inside clicks stopPropagation)
  useEffect(() => {
    if (!open) return
    const close = () => closeLevel?.()
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open, closeLevel])

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (hasChildren) {
      // Tell every other level to shut. FlyoutSiblings keeps one open item per
      // level, so siblings were already exclusive — but a branch somewhere else
      // in the menu (an item inside an expanded accordion, say) stayed open and
      // two flyouts hung over the page at once. A level whose own items include
      // the name being opened ignores this and stays put, so the chain from the
      // root down to the clicked item survives.
      if (!open) window.dispatchEvent(new CustomEvent('css:closeFlyouts', { detail: { path: [...path, item.name] } }))
      // A first guess before it opens so the flyout never paints at (0,0); the
      // layout effect corrects it once the popup can be measured.
      placePopup()
      onToggle?.(item.name)         // open this + close any open sibling
    } else {
      window.dispatchEvent(new CustomEvent('css:closeFlyouts', { detail: { path: [] } }))
      closeAll?.()
      onSelect(item)
    }
  }

  // Vertical = accordion inline expand in sidebar
  // An "orientation: vertical" item expands inline in the sidebar. In the top
  // bar that would stack a column inside the row and make the bar as tall as
  // the longest menu, so there it falls back to the normal drop-down flyout.
  // Listen for highlight event (from search → icon click)
  useEffect(() => {
    if (!hasChildren) return
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail
      const name: string = detail?.name
      const pathNames: string[] = detail?.path ?? []
      if (name === item.name || pathNames.includes(item.name)) {
        // this group is in the target path — expand it
        setAccordionOpen(true)
        if (name === item.name) {
          // this is the exact target — flash highlight
          setTimeout(() => {
            const el = document.querySelector<HTMLElement>(`[data-menuname="${item.name}"]`)
            if (el) {
              el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
              el.animate([
                { background: `${primary}44` },
                { background: `${primary}22` },
                { background: 'transparent' }
              ], { duration: 1400, easing: 'ease-out' })
              if (item.orientation !== 'vertical') el.click()
            }
          }, 80)
        }
      } else {
        // not in path — close this accordion to reset previous highlight
        setAccordionOpen(false)
      }
    }
    window.addEventListener('css:highlightMenu', handler)
    return () => window.removeEventListener('css:highlightMenu', handler)
  }, [item.name, hasChildren, primary])

  if (item.orientation === 'vertical' && hasChildren && !horizontal) {
    return (
      <div style={{ ...(customTheme ? { margin: '1px 6px' } : null), ...rootLine }}>
        <div data-menuname={item.name} onClick={() => {
            // first-level module: expanding it also opens the module dashboard (sub menus + pages),
            // collapsing it closes that tab
            if (depth === 0) window.dispatchEvent(new CustomEvent(accordionOpen ? 'css:closeModuleDash' : 'css:openModuleDash', { detail: item }))
            setAccordionOpen(o => !o)
          }}
          onMouseEnter={e => {
            if (!accordionOpen) (e.currentTarget as HTMLElement).style.background =
              customTheme ? primary + '18' : primary + '18'
          }}
          onMouseLeave={e => {
            if (!accordionOpen) (e.currentTarget as HTMLElement).style.background =
              customTheme ? 'transparent' : 'transparent'
          }}
          style={{
            display: 'flex', alignItems: 'center', gap: customTheme ? 9 : 10,
            padding: customTheme ? '9px 10px' : '9px 16px',
            cursor: 'pointer',
            background: accordionOpen
              ? (customTheme ? `linear-gradient(90deg,${primary}18 0%,${primary}08 100%)` : '#f3f4f6')
              : 'transparent',
            color: customTheme ? (accordionOpen ? primary : '#334155') : '#374151',
            fontSize: customTheme ? 12 : 13,
            fontWeight: 600,
            letterSpacing: customTheme ? '0.01em' : undefined,
            borderLeft: customTheme
              ? `3px solid ${accordionOpen ? primary : 'transparent'}`
              : '3px solid transparent',
            borderBottom: customTheme ? 'none' : '1px solid #e5e7eb',
            borderRadius: customTheme ? '0 6px 6px 0' : 0,
            transition: 'background .15s, color .15s, border-color .15s',
          }}>
          <span style={{
            color: accordionOpen ? primary : (customTheme ? primary + '88' : primary + 'aa'),
            flexShrink: 0,
            transition: 'color .15s',
          }}>
            <FolderIcon open={accordionOpen} icon={item.icon} color={accordionOpen ? primary : (customTheme ? primary + '88' : primary + 'aa')} />
          </span>
          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            onMouseEnter={(e:any)=>{ const el=e.currentTarget; el.title = el.scrollWidth > el.clientWidth ? (item.caption||item.name) : '' }}>
            {item.caption || item.name}
          </span>
          <span style={{
            color: accordionOpen ? primary : (customTheme ? '#94a3b8' : primary + 'aa'),
            flexShrink: 0,
            transition: 'transform .2s, color .15s',
            transform: accordionOpen ? 'rotate(90deg)' : 'rotate(0)',
            display: 'inline-flex', alignItems: 'center'
          }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
          </span>
        </div>
        {accordionOpen && (
          <div style={{ paddingLeft: customTheme ? 6 : 12, borderLeft: customTheme ? `1px solid ${primary}20` : 'none', marginLeft: customTheme ? 14 : 0 }}>
            <FlyoutSiblings items={item.children!} activePageName={activePageName}
              onSelect={onSelect} primary={primary} depth={depth + 1} closeAll={closeAll}
              path={[...path, item.name]} customTheme={customTheme} />
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      ref={itemRef}
      style={{ position: 'relative', ...(horizontal ? { flexShrink: 0 } : null),
        ...(!horizontal && customTheme ? { padding: '0 6px' } : null),
        ...rootLine }}
    >
      <div
        data-menuname={item.name}
        onClick={handleClick}
        onMouseDown={e => e.stopPropagation()}
        onMouseEnter={e => {
          if (!open && !isActive) (e.currentTarget as HTMLElement).style.background =
            customTheme ? primary + '12' : primary + '18'
        }}
        onMouseLeave={e => { if (!open && !isActive) (e.currentTarget as HTMLElement).style.background = 'transparent' }}
        style={{
        display: 'flex', alignItems: 'center', gap: customTheme && !horizontal ? 9 : 10,
        cursor: 'pointer',
        background: open
          ? (customTheme && !horizontal ? `linear-gradient(90deg,${primary}18 0%,${primary}08 100%)` : '#f3f4f6')
          : isActive
            ? (customTheme && !horizontal ? `linear-gradient(90deg,${primary}20 0%,${primary}0a 100%)` : `${primary}15`)
            : 'transparent',
        color: isActive ? primary : (customTheme && !horizontal ? '#334155' : '#374151'),
        fontWeight: isActive ? 600 : (customTheme && !horizontal ? 500 : 600),
        fontSize: customTheme ? 12 : 13,
        letterSpacing: customTheme && !horizontal ? '0.01em' : undefined,
        transition: 'background .15s, color .15s, border-color .15s',
        borderRadius: customTheme && !horizontal ? '0 6px 6px 0' : 0,
        // in the top bar the active marker is an underline, not a left edge
        ...(horizontal
          ? { padding: '9px 14px', whiteSpace: 'nowrap' as const,
              borderBottom: isActive ? `3px solid ${primary}` : '3px solid transparent' }
          : customTheme
            ? { padding: '7px 10px',
                borderLeft: isActive ? `3px solid ${primary}` : `3px solid transparent` }
            : { padding: '9px 16px',
                borderLeft: isActive ? `3px solid ${primary}` : '3px solid transparent' }),
      }}>
        <span style={{
          color: isActive ? primary : (customTheme && !horizontal ? primary + '88' : primary + 'aa'),
          flexShrink: 0,
          transition: 'color .15s',
        }}>
          {hasChildren
            ? <FolderIcon open={open} icon={item.icon} color={isActive ? primary : (customTheme && !horizontal ? primary + '88' : primary + 'aa')} />
            : item.icon
              ? <FolderIcon open={false} icon={item.icon} color={isActive ? primary : (customTheme && !horizontal ? primary + '88' : primary + 'aa')} />
              : <PageIcon pagetype={item.pagetype} />}
        </span>
        <span style={{ ...(horizontal ? null : { flex: 1 }), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onMouseEnter={(e:any)=>{ const el=e.currentTarget; el.title = el.scrollWidth > el.clientWidth ? (item.caption||item.name) : '' }}>
          {item.caption || item.name}
        </span>
        {hasChildren ? (
          <span style={{ color: primary + 'aa', flexShrink: 0, display: 'flex', alignItems: 'center' }}>
            {horizontal
              ? <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
              : <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
            }
          </span>
        ) : fav ? (
          <span
            role="button"
            title={isFav ? 'Remove from favourites' : 'Add to favourites'}
            onClick={e => { e.stopPropagation(); fav.toggleFav(favKey(item)) }}
            onMouseDown={e => e.stopPropagation()}
            style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', cursor: 'pointer', padding: '0 2px' }}>
            <StarIcon filled={isFav} color={primary} />
          </span>
        ) : null}
      </div>

      {/* Flyout popup — rendered into body via portal; children are mutually exclusive */}
      {hasChildren && open && createPortal(
        <div
          ref={popupRef}
          style={{
            position: 'fixed',
            top: popupPos.top,
            left: popupPos.left,
            zIndex: 9999,
            background: '#fff',
            borderRadius: customTheme ? 10 : 8,
            boxShadow: customTheme ? '0 8px 32px rgba(0,0,0,.18), 0 2px 8px rgba(0,0,0,.10)' : '0 8px 32px rgba(0,0,0,.16)',
            border: customTheme ? '1px solid #e2e8f0' : '1px solid #e5e7eb',
            minWidth: 220,
            maxHeight: '80vh',
            overflowY: 'auto',
            padding: customTheme ? '6px 0' : '4px 0',
          }}
          onMouseDown={e => e.stopPropagation()}
        >
          <FlyoutSiblings items={item.children!} activePageName={activePageName}
            onSelect={onSelect} primary={primary} depth={depth + 1}
            openLeft={flippedRef.current}
            path={[...path, item.name]}
            closeAll={() => { closeLevel?.(); closeAll?.() }}
            customTheme={customTheme} />
        </div>,
        document.body
      )}
    </div>
  )
}

// ── MobileTreeItem — accordion style for mobile ───────────────────────────────
function MobileTreeItem({ item, activePageName, onSelect, primary, depth = 0, closeAll }: {
  item: MenuItem; activePageName: string | null
  onSelect: (item: MenuItem) => void; primary: string; depth?: number
  closeAll?: () => void
}) {
  const hasChildren = (item.children?.length ?? 0) > 0
  const [open, setOpen] = useState(false)
  const isActive = item.pagecat === activePageName || item.name === activePageName
  const indent = 12 + depth * 14
  const fav = useContext(FavContext)
  const isFav = !!fav?.favs.includes(favKey(item))

  if (hasChildren) {
    return (
      <div>
        <div onClick={() => setOpen(o => !o)} style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: `8px ${indent}px`, cursor: 'pointer', userSelect: 'none',
          borderLeft: '3px solid transparent',   // same left edge as a screen row
          color: '#4b5563', fontSize: 13, fontWeight: 600,
          background: open ? '#f3f4f6' : 'transparent',
        }}>
          <FolderIcon open={open} icon={item.icon} color={primary} />
          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.caption || item.name}</span>
          {/* chevron on the right, the same side as the desktop menu */}
          <span style={{
            color: primary + 'aa', transition: 'transform .15s', flexShrink: 0,
            transform: open ? 'rotate(90deg)' : 'rotate(0)', display: 'inline-flex', alignItems: 'center'
          }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
          </span>
        </div>
        {open && item.children!.map(child => (
          <MobileTreeItem key={child.name} item={child} depth={depth + 1}
            activePageName={activePageName} onSelect={onSelect}
            primary={primary} closeAll={closeAll} />
        ))}
      </div>
    )
  }

  return (
    <div onClick={() => { closeAll?.(); onSelect(item) }}
      onMouseEnter={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = primary + '18' }}
      onMouseLeave={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = isActive ? `${primary}15` : 'transparent' }}
      style={{
      padding: `8px ${indent}px`, cursor: 'pointer', fontSize: 13,
      background: isActive ? `${primary}15` : 'transparent',
      color: isActive ? primary : '#374151',
      fontWeight: isActive ? 600 : 500,
      borderLeft: isActive ? `3px solid ${primary}` : '3px solid transparent',
      display: 'flex', alignItems: 'center', gap: 8,
    }}>
      <span style={{ color: isActive ? primary : primary + 'aa', flexShrink: 0 }}>
        {item.icon ? <FolderIcon open={false} icon={item.icon} color={isActive ? primary : primary + 'aa'} /> : <PageIcon pagetype={item.pagetype} />}
      </span>
      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onMouseEnter={(e:any)=>{ const el=e.currentTarget; el.title = el.scrollWidth > el.clientWidth ? (item.caption||item.name) : '' }}>
        {item.caption || item.name}
      </span>
      {fav && (
        <span
          role="button"
          title={isFav ? 'Remove from favourites' : 'Add to favourites'}
          onClick={e => { e.stopPropagation(); fav.toggleFav(favKey(item)) }}
          style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', cursor: 'pointer', padding: '0 2px' }}>
          <StarIcon filled={isFav} color={primary} />
        </span>
      )}
    </div>
  )
}

// ── MenuRoot — top-level menu: mobile accordion or desktop one-open flyout ─────
function MenuRoot({ menu, activePageName, onSelect, primary, horizontal, customTheme = false }: {
  menu: MenuItem[]; activePageName: string | null
  onSelect: (item: MenuItem) => void; primary: string
  /** top menu: the roots lie in a row across the page */
  horizontal?: boolean
  customTheme?: boolean
}) {
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 900)
  useEffect(() => {
    const handler = () => setIsMobile(window.innerWidth <= 900)
    window.addEventListener('resize', handler)
    return () => window.removeEventListener('resize', handler)
  }, [])
  if (isMobile) {
    return <>{menu.map((item, i) => (
      <React.Fragment key={item.name}>
        {startsScreenSection(menu, i) && <MenuSectionLabel text="Screens" />}
        <MobileTreeItem item={item} depth={0}
          activePageName={activePageName} onSelect={onSelect} primary={primary} />
      </React.Fragment>
    ))}</>
  }
  // Desktop: top-level siblings (Master/Transaction/Stock…) are mutually exclusive too.
  return <FlyoutSiblings items={menu} activePageName={activePageName}
    onSelect={onSelect} primary={primary} depth={0} horizontal={horizontal} customTheme={customTheme} />
}

// ── TabBar ────────────────────────────────────────────────────────────────────
function TabBar({ tabs, activeId, onSelect, onClose, primary }: {
  tabs: PageTab[]; activeId: string | null
  onSelect: (id: string) => void
  onClose: (id: string) => void
  primary: string
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [canScrollLeft,  setCanScrollLeft]  = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)

  // Update arrow visibility whenever scroll position or tab count changes
  const updateArrows = () => {
    const el = scrollRef.current
    if (!el) return
    setCanScrollLeft(el.scrollLeft > 0)
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
  }

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    updateArrows()
    el.addEventListener('scroll', updateArrows)
    const ro = new ResizeObserver(updateArrows)
    ro.observe(el)
    return () => { el.removeEventListener('scroll', updateArrows); ro.disconnect() }
  }, [tabs])

  // Auto-scroll active tab into view
  useEffect(() => {
    const el = scrollRef.current?.querySelector(`[data-tabid="${activeId}"]`) as HTMLElement
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
    setTimeout(updateArrows, 200)
  }, [activeId])

  // Mouse-wheel → horizontal scroll
  const onWheel = (e: React.WheelEvent) => {
    const el = scrollRef.current
    if (!el) return
    // Only intercept when there is overflow to scroll
    if (el.scrollWidth <= el.clientWidth) return
    e.preventDefault()
    el.scrollLeft += e.deltaY !== 0 ? e.deltaY : e.deltaX
  }

  // Arrow button scroll — one tab-width step (~160 px)
  const scrollBy = (dir: -1 | 1) => {
    scrollRef.current?.scrollBy({ left: dir * 160, behavior: 'smooth' })
    setTimeout(updateArrows, 250)
  }

  // Arrow button style
  const arrowBtn = (visible: boolean): React.CSSProperties => ({
    flexShrink: 0, width: 28, alignSelf: 'stretch',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: '#f9fafb', border: 'none',
    borderRight: '1px solid #e5e7eb',
    cursor: visible ? 'pointer' : 'default',
    color: visible ? '#6b7280' : '#d1d5db',
    fontSize: 13, transition: 'background .1s, color .1s',
    opacity: visible ? 1 : 0.4,
  })

  if (tabs.length === 0) return null

  return (
    <div style={{
      display: 'flex', alignItems: 'stretch',
      borderBottom: '1px solid #e5e7eb',
      background: '#f9fafb', flexShrink: 0,
      overflow: 'hidden',
    }}>
      {/* ← Left arrow */}
      <button
        style={arrowBtn(canScrollLeft)}
        onClick={() => canScrollLeft && scrollBy(-1)}
        onMouseEnter={e => { if (canScrollLeft) (e.currentTarget as HTMLElement).style.background = '#f0f0f0' }}
        onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = '#f9fafb'}
        tabIndex={-1}
      >‹</button>

      {/* Scrollable tab strip */}
      <div
        ref={scrollRef}
        onWheel={onWheel}
        style={{
          display: 'flex', alignItems: 'stretch',
          overflowX: 'auto', flex: 1,
          scrollbarWidth: 'none',
          msOverflowStyle: 'none',
        }}
      >
        {tabs.map((tab, ti) => {
          const isActive = tab.id === activeId
          return (
            <div key={tab.id} data-tabid={tab.id}
              // the shortcut is only worth mentioning while it exists
              title={tabs.length > 1
                ? `${tab.caption}${ti < 9 ? `  ·  Alt+${ti + 1}` : ''}  ·  Alt+← / Alt+→ to move  ·  Alt+X to close`
                : `${tab.caption}  ·  Alt+X to close`}
              onClick={() => onSelect(tab.id)}
              style={{
                display: 'flex', alignItems: 'center', gap: 6,
                padding: '0 14px', height: 38, flexShrink: 0,
                cursor: 'pointer', fontSize: 12, fontWeight: isActive ? 600 : 400,
                color: isActive ? primary : '#6b7280',
                background: isActive ? '#fff' : 'transparent',
                borderRight: '1px solid #e5e7eb',
                // The active bar is drawn below, not as a border — a border cannot be rounded
                // on its own, and the underline should not run edge to edge.
                borderBottom: '2px solid transparent',
                borderTopLeftRadius: isActive ? 8 : 0,
                borderTopRightRadius: isActive ? 8 : 0,
                transition: 'color .12s, background .12s',
                userSelect: 'none', position: 'relative',
              }}
              onMouseEnter={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = '#f3f4f6' }}
              onMouseLeave={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent' }}
            >
              <span style={{ color: isActive ? primary : primary + 'aa', flexShrink: 0 }}>
                <PageIcon pagetype={tab.pagetype} />
              </span>
              <span style={{ maxWidth: tab.caption.includes(' › ') ? 220 : 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {tab.loading ? '…' : tab.caption}
              </span>
              {/* Close button */}
              <span
                onClick={e => { e.stopPropagation(); onClose(tab.id) }}
                style={{
                  marginLeft: 2, width: 16, height: 16, borderRadius: '50%',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 11, color: '#9ca3af', flexShrink: 0, lineHeight: 1,
                }}
                onMouseEnter={e => {
                  ;(e.currentTarget as HTMLElement).style.background = '#e5e7eb'
                  ;(e.currentTarget as HTMLElement).style.color = '#374151'
                }}
                onMouseLeave={e => {
                  ;(e.currentTarget as HTMLElement).style.background = 'transparent'
                  ;(e.currentTarget as HTMLElement).style.color = '#9ca3af'
                }}
              >✕</span>
              {/* Active tab underline — rounded, inset from the tab's edges */}
              {isActive && (
                <span aria-hidden style={{
                  position: 'absolute', left: 8, right: 8, bottom: 0,
                  height: 3, borderRadius: 3, background: primary,
                }} />
              )}
            </div>
          )
        })}
      </div>

      {/* → Right arrow */}
      <button
        style={{ ...arrowBtn(canScrollRight), borderRight: 'none', borderLeft: '1px solid #e5e7eb' }}
        onClick={() => canScrollRight && scrollBy(1)}
        onMouseEnter={e => { if (canScrollRight) (e.currentTarget as HTMLElement).style.background = '#f0f0f0' }}
        onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = '#f9fafb'}
        tabIndex={-1}
      >›</button>
    </div>
  )
}

// ── PopupDialog — draggable + resizable floating window ───────────────────────
interface PopupDialogProps {
  title: string
  onClose: () => void
  isReport: boolean
  children: React.ReactNode
  saveDisabled?: boolean
  initialWidth?: number
  initialHeight?: number
  /** position in the popup stack (0 = first) — a popup opened from a popup sits above it */
  depth?: number
}

function PopupDialog({ title, onClose, isReport, children, saveDisabled = false, initialWidth, initialHeight, depth = 0 }: PopupDialogProps) {
  const MIN_W = 400; const MIN_H = 300
  // a nested popup is a little smaller and offset, so the one under it stays visible
  const shrink = Math.min(depth, 4) * 24
  const initW = initialWidth  ? Math.min(initialWidth,  window.innerWidth  - 20) : Math.round(window.innerWidth  * 0.92) - shrink * 2
  const initH = initialHeight ? Math.min(initialHeight, window.innerHeight - 20) : Math.round(window.innerHeight * 0.90) - shrink * 2
  const initX = Math.round((window.innerWidth  - initW) / 2)
  const initY = Math.round((window.innerHeight - initH) / 2)
  // this popup's own content — Save / Save & Close look for the form inside it, not the first one on the page
  const rootRef = useRef<HTMLDivElement>(null)

  const svc = useAppService()
  // Re-read primary on every render (storage event triggers re-render via themeKey)
  const [, forceUpdate] = useState(0)
  useEffect(() => {
    const handler = () => forceUpdate(n => n + 1)
    window.addEventListener('storage', handler)
    return () => window.removeEventListener('storage', handler)
  }, [])
  const primary = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
    || (window as any).__cssAppPrimary
    || svc.profile?.theme?.light?.primary || '#0747bd'

  const [box, setBox] = useState({ x: initX, y: initY, w: initW, h: initH })
  const [isMaximized, setIsMaximized] = useState(false)
  const [isMinimized, setIsMinimized] = useState(false)
  const prevBox = useRef({ x: initX, y: initY, w: initW, h: initH })
  const dragRef   = useRef<{ ox: number; oy: number; bx: number; by: number } | null>(null)
  const resizeRef = useRef<{ ox: number; oy: number; bx: number; by: number; bw: number; bh: number; dir: string } | null>(null)

  // ── Drag (move) ──
  const onDragDown = (e: React.MouseEvent) => {
    e.preventDefault()
    dragRef.current = { ox: e.clientX, oy: e.clientY, bx: box.x, by: box.y }
    const move = (ev: MouseEvent) => {
      if (!dragRef.current) return
      const nx = Math.max(0, Math.min(window.innerWidth  - box.w, dragRef.current.bx + ev.clientX - dragRef.current.ox))
      const ny = Math.max(0, Math.min(window.innerHeight - 60,    dragRef.current.by + ev.clientY - dragRef.current.oy))
      setBox(b => ({ ...b, x: nx, y: ny }))
    }
    const up = () => { dragRef.current = null; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  // ── Resize ──
  const onResizeDown = (e: React.MouseEvent, dir: string) => {
    e.preventDefault(); e.stopPropagation()
    resizeRef.current = { ox: e.clientX, oy: e.clientY, bx: box.x, by: box.y, bw: box.w, bh: box.h, dir }
    const move = (ev: MouseEvent) => {
      if (!resizeRef.current) return
      const { ox, oy, bx, by, bw, bh, dir: d } = resizeRef.current
      const dx = ev.clientX - ox; const dy = ev.clientY - oy
      let nx = bx, ny = by, nw = bw, nh = bh
      if (d.includes('e'))  nw = Math.max(MIN_W, bw + dx)
      if (d.includes('s'))  nh = Math.max(MIN_H, bh + dy)
      if (d.includes('w'))  { nw = Math.max(MIN_W, bw - dx); nx = bx + bw - nw }
      if (d.includes('n'))  { nh = Math.max(MIN_H, bh - dy); ny = by + bh - nh }
      setBox({ x: nx, y: ny, w: nw, h: nh })
      // Restores from minimized state on resize
      if (isMinimized) setIsMinimized(false)
    }
    const up = () => { resizeRef.current = null; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const handle = (dir: string, style: React.CSSProperties) => (
    <div key={dir} onMouseDown={e => onResizeDown(e, dir)}
      style={{ position: 'absolute', zIndex: 10, ...style,
        background: 'transparent',
        cursor: `${dir === 'n' || dir === 's' ? 'ns' : dir === 'e' || dir === 'w' ? 'ew' : dir.replace('n','').replace('s','')}-resize`,
      }} />
  )

  const btnB: React.CSSProperties = { padding: '8px 22px', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer', border: 'none', fontFamily:"'Outfit',sans-serif" }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 2000 + depth, pointerEvents: 'none' }}>
      <div ref={rootRef} style={{ position: 'absolute', left: box.x, top: box.y, width: box.w, height: box.h,
        background: '#fff', borderRadius: 8, boxShadow: '0 8px 40px rgba(0,0,0,.35)',
        display: 'flex', flexDirection: 'column', overflow: 'hidden', pointerEvents: 'all' }}>

        {/* Resize handles */}
        {handle('n',  { top: -4, left: 8, right: 8, height: 8 })}
        {handle('s',  { bottom: -4, left: 8, right: 8, height: 8 })}
        {handle('e',  { right: -4, top: 8, bottom: 8, width: 8 })}
        {handle('w',  { left: -4, top: 8, bottom: 8, width: 8 })}
        {handle('nw', { top: -4, left: -4, width: 14, height: 14 })}
        {handle('ne', { top: -4, right: -4, width: 14, height: 14 })}
        {handle('se', { bottom: -4, right: -4, width: 14, height: 14 })}
        {handle('sw', { bottom: -4, left: -4, width: 14, height: 14 })}

        {/* Drag bar — uses app theme primary color */}
        <div onMouseDown={onDragDown}
          style={{ padding: '9px 14px', background: primary, color: '#fff', cursor: 'move', userSelect: 'none',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0,
            boxShadow: '0 2px 6px rgba(0,0,0,.18)' }}>
          <span style={{ fontWeight: 700, fontSize: 14, letterSpacing: '0.01em' }}>{title}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {/* Minimize — shrink to title bar only; click again to restore */}
            <button onMouseDown={e => e.stopPropagation()}
              onClick={() => {
                if (isMinimized) {
                  // Restore — return to saved position and size
                  setBox(prevBox.current)
                  setIsMinimized(false)
                } else {
                  // Save current position/size, then move to bottom-left corner
                  // collapsed to title bar only — like a taskbar entry
                  if (!isMaximized) prevBox.current = { ...box }
                  setBox({
                    x: 16,
                    y: window.innerHeight - 44 - 16,  // 16px from bottom
                    w: Math.min(320, box.w),           // compact width
                    h: 44,                             // title bar height only
                  })
                  setIsMinimized(true)
                  setIsMaximized(false)
                }
              }}
              title={isMinimized ? 'Restore' : 'Minimize'}
              style={{ background: isMinimized ? 'rgba(251,191,36,.7)' : 'rgba(255,255,255,.18)',
                border: '1px solid rgba(255,255,255,.25)', color: '#fff',
                width: 26, height: 26, borderRadius: 5, cursor: 'pointer', fontSize: 13,
                display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'background .12s' }}
              onMouseEnter={e => (e.currentTarget.style.background = isMinimized ? 'rgba(251,191,36,.95)' : 'rgba(255,255,255,.32)')}
              onMouseLeave={e => (e.currentTarget.style.background = isMinimized ? 'rgba(251,191,36,.7)' : 'rgba(255,255,255,.18)')}>
              {isMinimized ? '▲' : '▬'}
            </button>
            {/* Maximize / Restore toggle */}
            <button onMouseDown={e => e.stopPropagation()}
              onClick={() => {
                if (isMaximized) {
                  setBox(prevBox.current)
                  setIsMaximized(false)
                  setIsMinimized(false)
                } else {
                  if (!isMinimized) prevBox.current = { ...box }
                  setBox({ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight })
                  setIsMaximized(true)
                  setIsMinimized(false)
                }
              }}
              title={isMaximized ? 'Restore' : 'Maximize'}
              style={{ background: 'rgba(255,255,255,.18)', border: '1px solid rgba(255,255,255,.25)', color: '#fff',
                width: 26, height: 26, borderRadius: 5, cursor: 'pointer', fontSize: 11,
                display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'background .12s' }}
              onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255,255,255,.32)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'rgba(255,255,255,.18)')}>
              {isMaximized ? '❐' : '▢'}
            </button>
            {/* Close */}
            <button onMouseDown={e => e.stopPropagation()} onClick={onClose} title="Close"
              style={{ background: 'rgba(220,38,38,.55)', border: '1px solid rgba(255,255,255,.2)', color: '#fff',
                width: 26, height: 26, borderRadius: 5, cursor: 'pointer', fontSize: 13,
                display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'background .12s' }}
              onMouseEnter={e => (e.currentTarget.style.background = 'rgba(220,38,38,.9)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'rgba(220,38,38,.55)')}>
              ✕
            </button>
          </div>
        </div>

        {/* Content — overflow:auto so report/form can scroll inside the popup */}
        <div style={{ flex: 1, overflow: 'hidden', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {children}
        </div>

        {/* Bottom bar — hidden for reports */}
        {!isReport && (
          <div style={{ padding: '8px 16px', borderTop: '1px solid #e5e7eb', background: '#f9fafb', display: 'flex', justifyContent: 'flex-end', gap: 8, flexShrink: 0 }}>
            <button
              disabled={saveDisabled}
              style={{ ...btnB, background: saveDisabled ? '#94a3b8' : primary, color: '#fff', cursor: saveDisabled ? 'not-allowed' : 'pointer', opacity: saveDisabled ? 0.6 : 1 }}
              onClick={() => { if (!saveDisabled) (rootRef.current?.querySelector('[data-popup-form-save]') as HTMLButtonElement)?.click() }}
              onMouseEnter={e => { if (!saveDisabled) e.currentTarget.style.background='#0636a0' }}
              onMouseLeave={e => { e.currentTarget.style.background = saveDisabled ? '#94a3b8' : primary }}>💾 Save &amp; Close</button>
            <button
              disabled={saveDisabled}
              style={{ ...btnB, background: saveDisabled ? '#94a3b8' : '#059669', color: '#fff', cursor: saveDisabled ? 'not-allowed' : 'pointer', opacity: saveDisabled ? 0.6 : 1 }}
              onClick={() => { if (!saveDisabled) (rootRef.current?.querySelector('[data-form-save-btn]') as HTMLButtonElement)?.click() }}
              onMouseEnter={e => { if (!saveDisabled) e.currentTarget.style.background='#047857' }}
              onMouseLeave={e => { e.currentTarget.style.background = saveDisabled ? '#94a3b8' : '#059669' }}>💾 Save</button>
            <button style={{ ...btnB, background: '#fff', color: '#374151', border: '1px solid #e5e7eb' }}
              onClick={onClose}
              onMouseEnter={e => e.currentTarget.style.background='#f3f4f6'}
              onMouseLeave={e => e.currentTarget.style.background='#fff'}>Close</button>
          </div>
        )}
      </div>
    </div>
  )
}

// ── TabContent — renders the page for one tab ─────────────────────────────────
// ── Tab content renderer ───────────────────────────────────────────────────────
const TabContent = React.memo(function TabContent({ tab, onOpenTab, onCaptionChange }: {
  tab: PageTab
  onOpenTab: (type: string, name: string, params: Record<string,any>, popUp: boolean, refOnClose: boolean, lcate?: string) => void
  onCaptionChange: (caption: string) => void
}) {
  const svc = useAppService()
  const { app: tabApp } = useAuthStore()
  // Popups are a STACK: a link inside a popup (Party View → a party's R/P Address) opens a new
  // popup above it. It used to be one slot, so the second popup replaced the first and closing it
  // left nothing — the Party View report closed with it.
  type TabPopup = { page: any; params: Record<string,any>; lcate: string; refOnClose: boolean; _key: number; popupWidth?: number; popupHeight?: number }
  const [popups, setPopups] = useState<TabPopup[]>([])
  const [refreshSignal, setRefreshSignal] = useState(0)
  const popupOpenCount = useRef(0)
  const [popupModified, setPopupModified] = useState(false)

  // Close the TOP popup. refOnClose → refresh what is under it: the popup report below
  // (remounted so it re-runs), or the tab's own report when it was the last popup.
  const popTop = useCallback((refOnClose?: boolean) => {
    setPopups(stack => {
      const top = stack[stack.length - 1]
      const rest = stack.slice(0, -1)
      const refresh = refOnClose ?? top?.refOnClose
      if (refresh) {
        const below = rest[rest.length - 1]
        if (below && below.page?._pageType === 'Report') {
          popupOpenCount.current += 1
          return [...rest.slice(0, -1), { ...below, _key: popupOpenCount.current }]
        }
        setRefreshSignal(s => s + 1)
      }
      return rest
    })
    setPopupModified(false)
  }, [])
  const closePopup = useCallback((refOnClose?: boolean) => popTop(refOnClose ?? false), [popTop])

  // ── css:closePopup — closes the top tab-level popup (link/report popup) ──────
  // Also triggers refOnClose refresh so the report / form under it reloads data.
  useEffect(() => {
    const handler = () => { popTop(undefined) }
    window.addEventListener('css:closePopup', handler)
    return () => window.removeEventListener('css:closePopup', handler)
  }, [])

  // ── css:refreshParent — explicit refresh from child popup expression ──────
  // refreshParent('data') → increment refreshSignal → parent reruns SQL
  // refreshParent('page') → full page reload of parent tab (rare)
  useEffect(() => {
    const handler = (e: Event) => {
      const mode = (e as CustomEvent).detail?.mode ?? 'data'
      if (mode === 'page') {
        window.location.reload()
      } else {
        setRefreshSignal(s => s + 1)
      }
    }
    window.addEventListener('css:refreshParent', handler)
    return () => window.removeEventListener('css:refreshParent', handler)
  }, [])

  const handleLinkClick = useCallback(async (info: LinkClickInfo) => {
    // DrillDown is handled entirely inside ReportViewer — no action needed here
    if (info.openType === 'DrillDown') return
    try {
      const page = await svc.loadPage(info.name.trim(), info.ltype === 'report' ? 'report' : 'screen')
      if (!page) return
      if (info.openType === 'Popup') {
        // startTransition: marks popup mount as non-urgent so the browser
        // stays responsive; existing 250+ rows don't block popup opening
        startTransition(() => {
          // Increment open counter so each popup open gets a unique _key.
          // This ensures FormPreview fully remounts even when the same form
          // is reopened (same page object, same schema.name) with different params.
          popupOpenCount.current += 1
          const next: TabPopup = { page, params: info.params, lcate: info.lcate, refOnClose: info.refOnClose, _key: popupOpenCount.current, popupWidth: info.popupWidth, popupHeight: info.popupHeight }
          setPopups(stack => [...stack, next])   // above the popup it was opened from
          setPopupModified(false)
        })
      } else {
        // Tab (default)
        onOpenTab(info.ltype, info.name.trim(), info.params, false, info.refOnClose, info.lcate)
      }
    } catch { /* ignore */ }
  }, [svc, onOpenTab])

  if (tab.loading) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12 }}>
        <div style={{ width: 28, height: 28, border: '3px solid #e5e7eb', borderTopColor: (window as any).__cssAppPrimary || '#0747bd', borderRadius: '50%', animation: 'csspin .7s linear infinite' }} />
        <span style={{ fontSize: 13, color: '#9ca3af' }}>Loading {tab.caption}...</span>
      </div>
    )
  }
  if (!tab.page) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: '#9ca3af' }}>
        <div style={{ fontSize: 13 }}>Failed to load page</div>
      </div>
    )
  }
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'auto' }}>
      {tab.page?._notifView
        ? <NotificationsView key={tab.loadKey || 'nv'} focusId={tab.page.focusId} />
        : tab.page?._module
        ? <ModuleDashboard item={tab.page._module} />
        : tab.page?._aiAgent
        ? (() => { try { return <AIAgent primary='#0747bd' app={tabApp || ''} /> } catch(e) { return <div style={{padding:20,color:'red'}}>AIAgent Error: {String(e)}</div> } })()
        : tab.page?._composite
        ? <CompositePage config={tab.page._composite} onExternalLink={handleLinkClick} />
        : tab.page?._dashboard
        ? <DashboardViewer dashboardId={tab.page._dashboardId} />
        : tab.page?._cview
        ? <CViewViewer viewIds={tab.page._viewId || ''} />
        : tab.page?._pageType === 'Report' && tab.page
        ? (() => {
            // Parse linkvalue — can be JSON object with named params or plain string
            let notifFeedParams: Record<string,any> | undefined
            let notifAutoRun = false
            if (tab.linkParams?._notifParam) {
              try {
                const parsed = JSON.parse(tab.linkParams._notifParam)
                if (parsed && typeof parsed === 'object') {
                  notifFeedParams = parsed
                  notifAutoRun    = true
                } else if (parsed !== null && parsed !== '') {
                  // a bare value ("123", 45) — same as an unparsable string: { value }
                  notifFeedParams = { value: parsed }
                  notifAutoRun    = true
                }
              } catch {
                notifFeedParams = { value: tab.linkParams._notifParam }
                notifAutoRun    = true
              }
            } else if (tab.linkParams && Object.keys(tab.linkParams).length) {
              notifFeedParams = tab.linkParams
              notifAutoRun    = true
            }
            // Use loadKey as feedSignal so clicking notification again re-runs the report
            const feedSig = notifAutoRun ? (tab.loadKey ? tab.loadKey.replace(/\D/g,'').slice(-6) : 1) : undefined
            return (
              <ReportViewer report={tab.page} onLinkClick={handleLinkClick}
                refreshSignal={refreshSignal} onCaptionChange={onCaptionChange}
                feedParams={notifFeedParams}
                feedSignal={feedSig ? Number(feedSig) : undefined}
                autoRun={notifAutoRun} />
            )
          })()
        : <FormPreview
            key={tab.loadKey ?? tab.id}
            page={tab.page}
            openRecId={tab.lcate === 'load' && tab.linkParams
              ? (tab.linkParams._recid ?? tab.linkParams[Object.keys(tab.linkParams)[0]] ?? undefined)
              : undefined}
            initialValues={tab.draft ?? (tab.lcate === 'open' && tab.linkParams ? tab.linkParams : undefined)}
          />
      }

      {/* Draggable + Resizable Popup Dialog */}
      {popups.map((popup, depth) => {
        const isTop = depth === popups.length - 1
        return (
        <PopupDialog
          key={popup._key}
          depth={depth}
          title={popup.page?.rcaption || popup.page?.caption || popup.page?.name || ''}
          onClose={() => closePopup(false)}
          initialWidth={popup.popupWidth}
          initialHeight={popup.popupHeight}
          isReport={popup.page?._pageType === 'Report'}
          saveDisabled={popup.page?._pageType !== 'Report' && (!isTop || !popupModified)}>
          {popup.page?._pageType === 'Report'
            // Link / report action → Popup: the passed params win (autoRun + feedParams, like a Tab) — not the
            // values remembered from the report's last run, nor its Parameter Expression
            ? <ReportViewer key={popup._key} report={{ ...popup.page, paramData: (popup.page?.paramData ?? []).map((p: any) => ({ ...p, paramDefaultValue: popup.params?.[p.paramName] ?? p.paramDefaultValue })) }}
                onLinkClick={handleLinkClick}
                {...(popup.params && Object.keys(popup.params).length ? { autoRun: true, feedParams: popup.params } : {})} />
            : <FormPreview
                key={popup._key}
                page={popup.page}
                hideToolbarSave
                openRecId={popup.lcate === 'load' && popup.params
                  ? (popup.params._recid ?? popup.params[Object.keys(popup.params)[0]] ?? undefined)
                  : undefined}
                initialValues={popup.lcate === 'open' && popup.params ? popup.params : undefined}
                onSaveClose={() => closePopup(popup.refOnClose)}
                onModifiedChange={isTop ? setPopupModified : undefined}
              />
          }
        </PopupDialog>
        )
      })}
    </div>
  )
})

// Stable memo wrapper — onCaptionChange is inline so use tab.id for key instead
const TabContentMemo = TabContent
// ── Empty state ───────────────────────────────────────────────────────────────
// ── HomeDashboard — what the user sees when no screen is open ────────────────
// Everything on it is real data the app already has: the menu, the user's
// favourites and recently opened screens, and the latest notifications.
const pageKind = (t?: string) =>
  t === 'Dashboard' ? 'Dashboard' : (t === 'View' || t === 'Report') ? 'Report' : 'Screen'

// ── ModuleDashboard — opened by expanding a first-level accordion menu in the sidebar ──
// The module at a glance: its sub menus as sections, each with its pages (Screen / Report /
// Dashboard …) as cards. Pages straight under the module come first; deeper levels are
// flattened under their sub menu with the path shown. A card opens the page like the menu.
function ModuleDashboard({ item }: { item: MenuItem }) {
  const primary = (getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim())
    || (window as any).__cssAppPrimary || '#0747bd'
  const svc = useAppService()
  const [q, setQ] = useState('')
  // Pending notifications whose link is a screen / report of THIS module. The bell's list is
  // capped (5), so the module asks for up to 100 itself and re-asks whenever the bell polls.
  const [notifs, setNotifs] = useState<any[]>([])
  const notifsOn = (svc.appProperties as any)?.others?.notifications !== false
  useEffect(() => {
    if (!notifsOn || !svc.appName) return
    let dead = false
    const load = () => apiInstance.get(`/api/notifications/${svc.appName}?limit=100`)
      .then(r => { if (!dead) setNotifs(r.data?.rows ?? []) }).catch(() => {})
    load()
    const sub = svc.notificationSubject.subscribe(() => load())
    return () => { dead = true; sub() }
  }, [svc, notifsOn])
  const leavesOf = (m: MenuItem, path: string[] = []): { it: MenuItem; path: string[] }[] =>
    (m.children ?? []).flatMap(c => (c.children?.length ?? 0) > 0 ? leavesOf(c, [...path, c.caption || c.name]) : [{ it: c, path }])
  const direct = (item.children ?? []).filter(c => !(c.children?.length))
  const groups = (item.children ?? []).filter(c => (c.children?.length ?? 0) > 0)
  const sections = [
    ...(direct.length ? [{ key: '__direct', title: item.caption || item.name, icon: item.icon, rows: direct.map(it => ({ it, path: [] as string[] })) }] : []),
    ...groups.map(g => ({ key: g.name, title: g.caption || g.name, icon: g.icon, rows: leavesOf(g) })),
  ]
  const ql = q.trim().toLowerCase()
  const shown = sections.map(sec => ({ ...sec, rows: ql ? sec.rows.filter(r => `${r.it.caption} ${r.it.name} ${r.path.join(' ')}`.toLowerCase().includes(ql)) : sec.rows }))
    .filter(sec => sec.rows.length)
  const all = sections.flatMap(sec => sec.rows)
  const counts = { Screen: 0, Report: 0, Dashboard: 0 } as Record<string, number>
  all.forEach(r => { counts[pageKind(r.it.pagetype)]++ })
  const open = (it: MenuItem) => window.dispatchEvent(new CustomEvent('css:openMenuItem', { detail: it }))
  // this module's pages by their page name (what a notification's link holds)
  const pageByKey = new Map<string, MenuItem>()
  all.forEach(r => { pageByKey.set(String(r.it.pagecat || r.it.name).trim().toLowerCase(), r.it); pageByKey.set(String(r.it.name).trim().toLowerCase(), r.it) })
  const modNotifs = notifs.filter(n => n?.link && pageByKey.has(String(n.link).trim().toLowerCase()))
  const markRead = async (n: any) => {
    if (await svc.markNotificationRead(n.id ?? n.notification_id)) {
      setNotifs(prev => prev.filter(x => (x.id ?? x.notification_id) !== (n.id ?? n.notification_id)))
      svc.refreshNotifications()
    }
  }
  const card: React.CSSProperties = { background: '#fff', borderRadius: 12, border: '1px solid #e5e7eb', boxShadow: '0 1px 3px rgba(16,24,40,.05)' }
  return (
    <div style={{ flex: 1, overflowY: 'auto', background: '#f5f7fa' }}>
      <div style={{ maxWidth: 1180, margin: '0 auto', padding: '18px 20px 32px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* header */}
        <div style={{ ...card, padding: '16px 20px', display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap',
          background: `linear-gradient(120deg, ${primary} 0%, ${primary}cc 70%, ${primary}99 100%)`, color: '#fff', border: 'none' }}>
          <span style={{ width: 44, height: 44, borderRadius: 12, background: 'rgba(255,255,255,.18)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            <FolderIconInner icon={item.icon} size={22} color="#fff" />
          </span>
          <div style={{ flex: 1, minWidth: 180 }}>
            <div style={{ fontSize: 20, fontWeight: 700 }}>{item.caption || item.name}</div>
            <div style={{ fontSize: 12.5, opacity: .9, marginTop: 3 }}>
              {groups.length} sub menu{groups.length === 1 ? '' : 's'} · {counts.Screen} screens · {counts.Report} reports · {counts.Dashboard} dashboards
            </div>
          </div>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search in this module…"
            style={{ width: 240, maxWidth: '100%', padding: '8px 12px', borderRadius: 8, border: 'none', fontSize: 13, outline: 'none', color: '#111827' }} />
          <button type="button" title="Close this module and go back to Home"
            onClick={() => window.dispatchEvent(new CustomEvent('css:goHome', { detail: { closeId: `mod_${item.name}` } }))}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 8, cursor: 'pointer',
              border: '1px solid rgba(255,255,255,.55)', background: 'rgba(255,255,255,.16)', color: '#fff',
              fontSize: 13, fontWeight: 600, fontFamily: 'inherit', whiteSpace: 'nowrap' }}
            onMouseEnter={e => { e.currentTarget.style.background = 'rgba(255,255,255,.28)' }}
            onMouseLeave={e => { e.currentTarget.style.background = 'rgba(255,255,255,.16)' }}>
            <FolderIconInner icon="home" size={15} color="#fff" /> Back to Home
          </button>
        </div>
        {/* Pending notifications for this module's screens / reports */}
        {modNotifs.length > 0 && (
          <div style={{ ...card, padding: 16, borderLeft: '4px solid #ef4444' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, fontSize: 13.5, fontWeight: 700, color: '#111827' }}>
              <FolderIconInner icon="bell" size={15} color="#ef4444" />
              Pending Notifications
              <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', background: '#ef4444', borderRadius: 999, padding: '1px 8px' }}>{modNotifs.length}</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 320, overflowY: 'auto' }}>
              {modNotifs.slice(0, 50).map(n => {
                const pg = pageByKey.get(String(n.link).trim().toLowerCase())
                return <NotifRow key={n.id ?? n.notification_id} n={n} primary={primary} pageCaption={pg ? (pg.caption || pg.name) : undefined} onRead={markRead} />
              })}
            </div>
          </div>
        )}
        {!shown.length && <div style={{ ...card, padding: 24, textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>{ql ? 'No page matches your search.' : 'This module has no pages yet.'}</div>}
        {shown.map(sec => (
          <div key={sec.key} style={{ ...card, padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, fontSize: 13.5, fontWeight: 700, color: '#111827' }}>
              <FolderIconInner icon={sec.icon} size={15} color={primary} />
              {sec.title}
              <span style={{ fontSize: 11, fontWeight: 600, color: primary, background: primary + '14', borderRadius: 999, padding: '1px 8px' }}>{sec.rows.length}</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 10 }}>
              {sec.rows.map(({ it, path }) => (
                <button key={it.name} type="button" onClick={() => open(it)} title={it.caption || it.name}
                  style={{ border: '1px solid #e5e7eb', borderRadius: 10, background: '#fff', padding: '11px 12px', cursor: 'pointer',
                    display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left', fontFamily: 'inherit', minWidth: 0 }}
                  onMouseEnter={e => { e.currentTarget.style.borderColor = primary; e.currentTarget.style.background = primary + '08' }}
                  onMouseLeave={e => { e.currentTarget.style.borderColor = '#e5e7eb'; e.currentTarget.style.background = '#fff' }}>
                  <span style={{ width: 32, height: 32, borderRadius: 8, background: primary + '14', color: primary, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <PageIconInner pagetype={it.pagetype} />
                  </span>
                  <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: '#111827', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.caption || it.name}</span>
                    <span style={{ fontSize: 10.5, color: '#9ca3af', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {pageKind(it.pagetype).toUpperCase()}{path.length ? ` · ${path.join(' › ')}` : ''}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Notification row (module dashboard card + full Notifications view) ─────────
function NotifRow({ n, pageCaption, primary, highlight, onRead }: {
  n: any; pageCaption?: string; primary: string; highlight?: boolean; onRead: (n: any) => void
}) {
  const tc = n.type === 'error' ? '#ef4444' : n.type === 'warning' ? '#f59e0b' : n.type === 'success' ? '#22c55e' : primary
  return (
    <div data-notif-id={String(n.id ?? n.notification_id)}
      style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '9px 11px',
        border: `1px solid ${highlight ? primary : '#f0f0f0'}`, borderLeft: `3px solid ${tc}`, borderRadius: 8,
        background: highlight ? primary + '0d' : '#fff', boxShadow: highlight ? `0 0 0 2px ${primary}22` : undefined }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: '#111827' }}>{n.title || 'Notification'}</span>
          {pageCaption && <span style={{ fontSize: 10.5, fontWeight: 600, color: primary, background: primary + '14', borderRadius: 999, padding: '1px 8px' }}>{pageCaption}</span>}
          {n.priority === 'high' && <span style={{ fontSize: 10, fontWeight: 700, color: '#b91c1c' }}>HIGH</span>}
        </div>
        {n.message && <div style={{ fontSize: 12, color: '#4b5563', marginTop: 3, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{n.message}</div>}
        {n.created_date && <div style={{ fontSize: 10.5, color: '#9ca3af', marginTop: 3 }}>{new Date(n.created_date).toLocaleString()}</div>}
      </div>
      <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
        {(n.linktype || n.link || n.url) && (
          <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('css:openNotification', { detail: n }))}
            style={{ padding: '4px 10px', fontSize: 11.5, fontWeight: 600, borderRadius: 6, border: 'none', background: primary, color: '#fff', cursor: 'pointer' }}>Open</button>
        )}
        <button type="button" onClick={() => onRead(n)}
          style={{ padding: '4px 10px', fontSize: 11.5, fontWeight: 600, borderRadius: 6, border: `1px solid ${tc}55`, background: '#fff', color: tc, cursor: 'pointer' }}>✓ Read</button>
      </div>
    </div>
  )
}

// ── NotificationsView — every pending notification, grouped by module ──────────
// Opened from the main dashboard's Notifications card (an item or View all). Same rows as a
// module dashboard's card; the item that was clicked is highlighted and scrolled to.
function NotificationsView({ focusId }: { focusId?: string }) {
  const primary = (getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim())
    || (window as any).__cssAppPrimary || '#0747bd'
  const svc = useAppService()
  const menu = useMenu()
  const [rows, setRows] = useState<any[] | null>(null)
  const [q, setQ] = useState('')
  useEffect(() => {
    if (!svc.appName) return
    let dead = false
    const load = () => apiInstance.get(`/api/notifications/${svc.appName}?limit=100`)
      .then(r => { if (!dead) setRows(r.data?.rows ?? []) }).catch(() => { if (!dead) setRows([]) })
    load()
    const unsub = svc.notificationSubject.subscribe(() => load())
    return () => { dead = true; unsub() }
  }, [svc])
  useEffect(() => {
    if (!focusId || !rows) return
    const el = document.querySelector(`[data-notif-id="${CSS.escape(focusId)}"]`)
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [focusId, rows])
  // page name → { page, module }
  const pageInfo = new Map<string, { page: MenuItem; module: MenuItem | null }>()
  const walk = (items: MenuItem[], mod: MenuItem | null) => items.forEach(it => {
    if ((it.children?.length ?? 0) > 0) walk(it.children!, mod ?? it)
    else {
      const info = { page: it, module: mod }
      pageInfo.set(String(it.pagecat || it.name).trim().toLowerCase(), info)
      pageInfo.set(String(it.name).trim().toLowerCase(), info)
    }
  })
  walk(menu as MenuItem[], null)
  const ql = q.trim().toLowerCase()
  const list = (rows ?? []).filter(n => !ql || `${n.title} ${n.message} ${n.link}`.toLowerCase().includes(ql))
  const groups = new Map<string, { title: string; icon?: string | null; items: any[] }>()
  for (const n of list) {
    const info = n.link ? pageInfo.get(String(n.link).trim().toLowerCase()) : undefined
    const key = info?.module?.name ?? '__other'
    if (!groups.has(key)) groups.set(key, { title: info?.module ? (info.module.caption || info.module.name) : 'General', icon: info?.module?.icon, items: [] })
    groups.get(key)!.items.push(n)
  }
  const read = async (n: any) => {
    if (await svc.markNotificationRead(n.id ?? n.notification_id)) {
      setRows(prev => (prev ?? []).filter(x => (x.id ?? x.notification_id) !== (n.id ?? n.notification_id)))
      svc.refreshNotifications()
    }
  }
  const readAll = async () => { if (await svc.markAllNotificationsRead()) setRows([]) }
  const card: React.CSSProperties = { background: '#fff', borderRadius: 12, border: '1px solid #e5e7eb', boxShadow: '0 1px 3px rgba(16,24,40,.05)' }
  return (
    <div style={{ flex: 1, overflowY: 'auto', background: '#f5f7fa' }}>
      <div style={{ maxWidth: 1180, margin: '0 auto', padding: '18px 20px 32px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ ...card, padding: '16px 20px', display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap',
          background: `linear-gradient(120deg, ${primary} 0%, ${primary}cc 70%, ${primary}99 100%)`, color: '#fff', border: 'none' }}>
          <span style={{ width: 44, height: 44, borderRadius: 12, background: 'rgba(255,255,255,.18)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            <FolderIconInner icon="bell" size={22} color="#fff" />
          </span>
          <div style={{ flex: 1, minWidth: 180 }}>
            <div style={{ fontSize: 20, fontWeight: 700 }}>Notifications</div>
            <div style={{ fontSize: 12.5, opacity: .9, marginTop: 3 }}>
              {rows === null ? 'Loading…' : `${(rows ?? []).length} pending · ${groups.size} module${groups.size === 1 ? '' : 's'}`}
            </div>
          </div>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search notifications…"
            style={{ width: 220, maxWidth: '100%', padding: '8px 12px', borderRadius: 8, border: 'none', fontSize: 13, outline: 'none', color: '#111827' }} />
          {(rows ?? []).length > 0 && (
            <button type="button" onClick={readAll}
              style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid rgba(255,255,255,.6)', background: 'rgba(255,255,255,.15)', color: '#fff', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }}>✓ Mark all as read</button>
          )}
        </div>
        {rows !== null && !list.length && (
          <div style={{ ...card, padding: 28, textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>
            {ql ? 'No notification matches your search.' : "You're all caught up — no pending notifications."}
          </div>
        )}
        {[...groups.entries()].map(([key, g]) => (
          <div key={key} style={{ ...card, padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, fontSize: 13.5, fontWeight: 700, color: '#111827' }}>
              <FolderIconInner icon={g.icon ?? 'bell'} size={15} color={primary} />
              {g.title}
              <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', background: '#ef4444', borderRadius: 999, padding: '1px 8px' }}>{g.items.length}</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {g.items.map(n => {
                const info = n.link ? pageInfo.get(String(n.link).trim().toLowerCase()) : undefined
                return <NotifRow key={n.id ?? n.notification_id} n={n} primary={primary}
                  pageCaption={info ? (info.page.caption || info.page.name) : undefined}
                  highlight={!!focusId && String(n.id ?? n.notification_id) === focusId} onRead={read} />
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function HomeDashboard({ username, appTitle, menu, leaves, mostUsedItems, usage, recentItems, notifications, notifTotal, showNotifications = true, chatUnread, onOpenChat, primary, onOpen, onOpenMenu, onOpenNotifications }: {
  /** chat on (plugin + Security + user): unread chat count tile; click opens the chat room. Omit to hide */
  chatUnread?: number; onOpenChat?: () => void
  /** css-admin → Security → Notifications off: no Notifications tile / card */
  showNotifications?: boolean
  username: string; appTitle: string
  menu: MenuItem[]; leaves: MenuItem[]; mostUsedItems: MenuItem[]; usage: Record<string, number>; recentItems: MenuItem[]
  notifications: any[]; primary: string
  /** all pending on the server (the list is capped) */
  notifTotal?: number
  onOpen: (item: MenuItem) => void
  /** open the side menu; with a group name, expand/open that group */
  onOpenMenu: (groupName?: string) => void
  onOpenNotifications: () => void
}) {
  const svc = useAppService()
  const bgPath = (svc.profile as any)?.backgroundPath
    || (svc.appProperties as any)?.backgroundPath
    || (svc.appProperties as any)?.others?.backgroundPath

  const now = new Date()
  const hour = now.getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
  const dateText = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

  const counts = { Screen: 0, Report: 0, Dashboard: 0 } as Record<string, number>
  leaves.forEach(l => { counts[pageKind(l.pagetype)]++ })
  const groups = menu.filter(m => (m.children?.length ?? 0) > 0)
  const countLeaves = (m: MenuItem): number =>
    (m.children?.length ?? 0) > 0 ? m.children!.reduce((s, c) => s + countLeaves(c), 0) : 1

  const card: React.CSSProperties = {
    background: '#fff', borderRadius: 12, border: '1px solid #e5e7eb',
    boxShadow: '0 1px 3px rgba(16,24,40,.05)', padding: 18, minWidth: 0,
  }
  const cardTitle: React.CSSProperties = {
    fontSize: 13, fontWeight: 700, color: '#111827', marginBottom: 12,
    display: 'flex', alignItems: 'center', gap: 8,
  }
  const hint: React.CSSProperties = { fontSize: 12.5, color: '#9ca3af', lineHeight: 1.6 }
  const row: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 8,
    cursor: 'pointer', fontSize: 13, color: '#374151', border: 'none', background: 'transparent',
    width: '100%', textAlign: 'left', fontFamily: 'inherit',
  }
  const hover = {
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => { e.currentTarget.style.background = primary + '12' },
    onMouseLeave: (e: React.MouseEvent<HTMLElement>) => { e.currentTarget.style.background = 'transparent' },
  }
  const KindBadge = ({ t }: { t?: string }) => (
    <span style={{ marginLeft: 'auto', fontSize: 10, fontWeight: 600, letterSpacing: '.05em', color: '#9ca3af', textTransform: 'uppercase', flexShrink: 0 }}>
      {pageKind(t)}
    </span>
  )

  return (
    <div style={{ flex: 1, overflowY: 'auto', background: '#f5f7fa' }}>
      <div style={{ maxWidth: 1180, margin: '0 auto', padding: '20px 20px 32px', display: 'flex', flexDirection: 'column', gap: 16 }}>

        {/* Hero — greeting; the app's background image, when one is set, sits behind it */}
        <div style={{
          borderRadius: 14, padding: '22px 24px', color: '#fff', position: 'relative', overflow: 'hidden',
          background: bgPath
            ? `linear-gradient(90deg, ${primary}ee 0%, ${primary}aa 55%, ${primary}33 100%), url(${bgPath}) center/cover no-repeat`
            : `linear-gradient(120deg, ${primary} 0%, ${primary}cc 60%, ${primary}99 100%)`,
          display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap',
        }}>
          <div style={{ background: '#fff', borderRadius: 12, padding: 8, display: 'inline-flex', flexShrink: 0 }}>
            <CSSLogo size={40} />
          </div>
          <div style={{ flex: 1, minWidth: 200 }}>
            <div style={{ fontSize: 22, fontWeight: 700, lineHeight: 1.25 }}>{greeting}, {username}</div>
            <div style={{ fontSize: 13, opacity: .9, marginTop: 4 }}>{dateText} · {appTitle}</div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
            <NexGenWord color="#fff" size={24} />
            <div style={{ fontSize: 11.5, fontStyle: 'italic', opacity: .85 }}>{PRODUCT_TAGLINE}</div>
          </div>
        </div>

        {/* Stats — counts from the menu this user can see */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
          {[
            { label: 'Modules', value: groups.length, icon: 'layers' },
            { label: 'Screens', value: counts.Screen, icon: 'monitor' },
            { label: 'Reports', value: counts.Report, icon: 'file-text' },
            { label: 'Dashboards', value: counts.Dashboard, icon: 'chart-bar' },
            ...(showNotifications ? [{ label: 'Notifications', value: Math.max(notifTotal ?? 0, notifications.length), icon: 'bell', onClick: onOpenNotifications }] : []),
            ...(onOpenChat ? [{ label: 'Chat', value: chatUnread ?? 0, icon: 'message-circle', onClick: onOpenChat }] : []),
          ].map((s: { label: string; value: number; icon: string; onClick?: () => void }) => (
            <div key={s.label} onClick={s.onClick}
              style={{ ...card, padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 12, cursor: s.onClick ? 'pointer' : 'default' }}>
              <span style={{ width: 38, height: 38, borderRadius: 10, background: primary + '14', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                <FolderIconInner icon={s.icon} size={18} color={primary} />
              </span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 22, fontWeight: 700, color: '#111827', lineHeight: 1.1 }}>{s.value}</div>
                <div style={{ fontSize: 12, color: '#6b7280', marginTop: 2 }}>{s.label}</div>
              </div>
            </div>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16, alignItems: 'start' }}>
          {/* Most used — this user's top screens by open count (nothing hard-coded) */}
          <div style={card}>
            <div style={cardTitle}>
              <FolderIconInner icon="trending-up" size={14} color={primary} /> Most used
            </div>
            {mostUsedItems.length === 0
              ? <div style={hint}>Your most-used screens will appear here automatically as you work.</div>
              : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 8 }}>
                  {mostUsedItems.map(it => (
                    <button key={favKey(it)} type="button" title={it.caption || it.name} onClick={() => onOpen(it)}
                      style={{ border: '1px solid #e5e7eb', borderRadius: 10, background: '#fff', padding: '12px 10px',
                        cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8,
                        fontFamily: 'inherit', textAlign: 'left', minWidth: 0 }}
                      onMouseEnter={e => { e.currentTarget.style.borderColor = primary; e.currentTarget.style.background = primary + '08' }}
                      onMouseLeave={e => { e.currentTarget.style.borderColor = '#e5e7eb'; e.currentTarget.style.background = '#fff' }}>
                      <span style={{ color: primary }}>
                        {it.icon ? <FolderIcon icon={it.icon} color={primary} /> : <PageIcon pagetype={it.pagetype} />}
                      </span>
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: '#1f2937', lineHeight: 1.35, overflow: 'hidden',
                        display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' } as React.CSSProperties}>
                        {it.caption || it.name}
                      </span>
                      <span style={{ fontSize: 11, color: '#9ca3af' }}>
                        Opened {usage[favKey(it)]} {usage[favKey(it)] === 1 ? 'time' : 'times'}
                      </span>
                    </button>
                  ))}
                </div>}
          </div>

          {/* Recently opened */}
          <div style={card}>
            <div style={cardTitle}>
              <FolderIconInner icon="clock" size={14} color={primary} /> Recently opened
            </div>
            {recentItems.length === 0
              ? <div style={hint}>Screens you open will appear here so you can get back to them in one click.</div>
              : recentItems.map(it => (
                  <button key={favKey(it)} type="button" style={row} onClick={() => onOpen(it)} {...hover}>
                    <span style={{ color: primary + 'cc' }}><PageIcon pagetype={it.pagetype} /></span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.caption || it.name}</span>
                    <KindBadge t={it.pagetype} />
                  </button>
                ))}
          </div>

          {/* Notifications (hidden when css-admin → Security → Notifications is off) */}
          {showNotifications && <div style={card}>
            <div style={cardTitle}>
              <FolderIconInner icon="bell" size={14} color={primary} /> Notifications
              {notifications.length > 0 && (
                <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('css:openNotifView', { detail: {} }))}
                  style={{ marginLeft: 'auto', border: 'none', background: 'none', color: primary, fontSize: 12, fontWeight: 600, cursor: 'pointer', padding: 0 }}>
                  View all
                </button>
              )}
            </div>
            {notifications.length === 0
              ? <div style={hint}>You're all caught up — no new notifications.</div>
              : notifications.slice(0, 5).map((n, i) => {
                  const c = n.type === 'error' ? '#ef4444' : n.type === 'warning' ? '#f59e0b' : n.type === 'success' ? '#22c55e' : primary
                  return (
                    <button key={n.id || i} type="button" style={{ ...row, alignItems: 'flex-start' }} {...hover}
                      onClick={() => window.dispatchEvent(new CustomEvent('css:openNotifView', { detail: { focusId: String(n.id ?? n.notification_id) } }))}>
                      <span style={{ width: 8, height: 8, borderRadius: 4, background: c, marginTop: 5, flexShrink: 0 }} />
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: 'block', fontWeight: 600, color: '#111827', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.title}</span>
                        {n.message && <span style={{ display: 'block', fontSize: 12, color: '#6b7280', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.message}</span>}
                      </span>
                    </button>
                  )
                })}
          </div>}
        </div>

        {/* Modules — the top-level menu groups */}
        {groups.length > 0 && (
          <div style={card}>
            <div style={cardTitle}>
              <FolderIconInner icon="layers" size={14} color={primary} /> Modules
              <span style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 500, color: '#9ca3af' }}>Opens the module</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 8 }}>
              {groups.map(g => (
                <button key={g.name} type="button" title={g.caption || g.name}
                  onClick={() => {
                    // same as clicking the module in the side menu: the group opens there, and
                    // the module dashboard (its sub menus + pages) opens in a tab
                    onOpenMenu(g.name)
                    window.dispatchEvent(new CustomEvent('css:openModuleDash', { detail: g }))
                  }}
                  style={{ ...row, border: '1px solid #eef0f3', padding: '10px 12px' }} {...hover}>
                  <span style={{ width: 30, height: 30, borderRadius: 8, background: primary + '12', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <FolderIcon icon={g.icon} color={primary} />
                  </span>
                  <span style={{ minWidth: 0 }}>
                    <span style={{ display: 'block', fontWeight: 600, color: '#1f2937', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.caption || g.name}</span>
                    <span style={{ display: 'block', fontSize: 11.5, color: '#9ca3af' }}>{countLeaves(g)} items</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ── SessionClosedScreen — shown when the POS session is locked (session_logout='1') ─
function SessionClosedScreen() {
  return (
    <div style={{
      width: '100%', height: '100%', display: 'flex',
      alignItems: 'center', justifyContent: 'center',
      flexDirection: 'column', gap: 14, padding: 24, textAlign: 'center',
      background: '#fff',
    }}>
      <div style={{ fontSize: 48, lineHeight: 1 }}>⚠️</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: '#b91c1c' }}>
        Session Closed
      </div>
      <div style={{ fontSize: 15, color: '#374151', maxWidth: 460 }}>
        Today's session has been closed.
      </div>
      <div style={{ fontSize: 14, color: '#6b7280', maxWidth: 460 }}>
        Please contact your Administrator for assistance.
      </div>
    </div>
  )
}

// ── Unsaved Changes guard ─────────────────────────────────────────────────────
// Shown when a tab with a modified form is closed. Fully keyboard-driven: the
// first button takes focus as it opens, ↓ / ↑ walk the buttons, Enter presses
// the focused one (the browser's own behaviour) and Esc cancels. The arrow and
// Esc keys are caught on window so they work even if a click has moved focus
// off the buttons; Enter is left alone so it is not handled twice.
function UnsavedGuardDialog({ guard, primary }: {
  guard: { message: string; showDraft?: boolean; onClear: () => void; onDraft: () => void; onCancel: () => void }
  primary: string
}) {
  const btns = useRef<(HTMLButtonElement | null)[]>([])
  const count = guard.showDraft !== false ? 3 : 2
  const onCancelRef = useRef(guard.onCancel)
  onCancelRef.current = guard.onCancel

  useEffect(() => { btns.current[0]?.focus() }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancelRef.current(); return }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault(); e.stopPropagation()
      const list = btns.current.filter(Boolean) as HTMLButtonElement[]
      if (!list.length) return
      const at = list.indexOf(document.activeElement as HTMLButtonElement)
      // focus elsewhere → ↓ starts at the first button, ↑ at the last
      const next = at < 0
        ? (e.key === 'ArrowDown' ? 0 : list.length - 1)
        : (at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length
      list[next]?.focus()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [count])

  const base: React.CSSProperties = {
    padding: '9px 0', borderRadius: 8, fontSize: 13, cursor: 'pointer', width: '100%',
  }
  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 9999,
      background: 'rgba(0,0,0,0.45)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>
      {/* the buttons carry custom colours, so they need a focus ring of their own */}
      <style>{`.css-ug-btn:focus { outline: 2px solid ${primary}; outline-offset: 2px }`}</style>
      <div style={{
        background: '#fff', borderRadius: 12, padding: '24px 28px',
        maxWidth: 380, width: '90%',
        boxShadow: '0 24px 64px rgba(0,0,0,0.28)',
        fontFamily: 'Outfit, sans-serif',
      }}>
        <div style={{ fontSize: 22, marginBottom: 8 }}>⚠️</div>
        <div style={{ fontSize: 15, fontWeight: 700, color: '#111', marginBottom: 6 }}>
          Unsaved Changes
        </div>
        <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 20, lineHeight: 1.5 }}>
          {guard.message}<br />
          Do you want to save a draft or discard changes?
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {/* built as a list so the refs stay in order whether or not Save
              Draft is offered — the first one is the one that takes focus */}
          {([
            ...(guard.showDraft !== false
              ? [{ label: '💾 Save Draft', onClick: guard.onDraft,
                   style: { border: 'none', background: primary, color: '#fff', fontWeight: 600 } }]
              : []),
            { label: '🗑 Discard Changes', onClick: guard.onClear,
              style: { border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontWeight: 600 } },
            { label: 'Cancel', onClick: guard.onCancel,
              style: { border: '1px solid #e5e7eb', background: '#f9fafb', color: '#6b7280', fontWeight: 500 } },
          ] as { label: string; onClick: () => void; style: React.CSSProperties }[]).map((b, i) => (
            <button key={b.label} ref={el => { btns.current[i] = el }} className="css-ug-btn"
              onClick={b.onClick} style={{ ...base, ...b.style }}>
              {b.label}
            </button>
          ))}
        </div>
        <div style={{ marginTop: 12, fontSize: 11, color: '#9ca3af', textAlign: 'center' }}>
          ↑ ↓ to choose · Enter to confirm · Esc to cancel
        </div>
      </div>
    </div>
  )
}

// ── Home ──────────────────────────────────────────────────────────────────────
/** menu page types the chatbot opens through handleSelectMenu (no page name to load — their config is in the menu item) */
const MENU_OPENED = new Set(['Dashboard', 'cView', 'Composite'])

export default function Home() {
  const { user, app, logout, token } = useAuthStore()
  const isQRLogin = !!(user as any)?._isQRLogin
  const navigate = useNavigate()
  const svc = useAppService()
  const menu = useMenu()

  const [tabs, setTabs] = useState<PageTab[]>([])
  const [activeTabId, setActiveTabId] = useState<string | null>(null)
  // Draft store — keyed by pageName, survives tab close
  const [draftStore, setDraftStore] = useState<Record<string, Record<string, any>>>(() => {
    try { return JSON.parse(sessionStorage.getItem('css_draft_store') ?? '{}') } catch { return {} }
  })
  // Draft confirm dialog
  const [draftConfirm, setDraftConfirm] = useState<{
    pageName: string
    onYes: () => void
    onNo: () => void
  } | null>(null)
  // Global popup opened from action scripts via openReport/openScreen(..., {popUp:true})
  const [scriptPopup, setScriptPopup] = useState<{ page: any; params: Record<string, any>; ltype: string; popupWidth?: number; popupHeight?: number } | null>(null)
  const [menuLoading, setMenuLoading] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(window.innerWidth > 900)

  const [isMobile, setIsMobile]       = useState(window.innerWidth <= 900 || /Mobi|Android/i.test(navigator.userAgent))

  // ── Session validity polling — detects kick/deactivation every 10s ──────────
  // Only while this browser tab is visible (a background tab polled the server forever);
  // coming back to the tab checks straight away.
  // The poll also returns the user's current chat / chatbot flags (css-admin → Users),
  // so switching them takes effect without signing in again (the login copy was stale).
  const [liveUserFlags, setLiveUserFlags] = useState<{ chat?: string | null; chatbot?: string | null } | null>(null)
  useEffect(() => {
    if (!app) return
    const poll = async () => {
      if (document.hidden) return
      try {
        const r: any = await checkSession(app)
        const f = r?.data?.user
        if (f && typeof f === 'object') {
          setLiveUserFlags(prev => (prev && prev.chat === f.chat && prev.chatbot === f.chatbot) ? prev : { chat: f.chat, chatbot: f.chatbot })
        }
      } catch { /* interceptor handles USER_INACTIVE → logout */ }
    }
    poll()
    const id = setInterval(poll, 10_000)
    const onVisible = () => { if (!document.hidden) void poll() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible) }
  }, [app])

  const [notifPopup, setNotifPopup] = useState<any | null>(null)

  // ── Unsaved changes guard ─────────────────────────────────────────────────
  // When switching tabs/menu with a modified form, show a confirmation dialog.
  const [unsavedGuard, setUnsavedGuard] = useState<{
    message: string
    showDraft?: boolean
    onClear: () => void
    onDraft: () => void
    onCancel: () => void
  } | null>(null)

  // Check if active tab's form has unsaved changes
  const getActiveModified = () => {
    const btn = document.querySelector<HTMLButtonElement>('[data-form-save-btn]')
    return btn?.getAttribute('data-form-modified') === '1'
  }

  // Get active form values for draft
  const getActiveFormValues = (): Record<string, any> => {
    const btn = document.querySelector<HTMLButtonElement>('[data-form-save-btn]')
    if (!btn) return {}
    try {
      const valAttr = btn.getAttribute('data-form-values')
      return valAttr ? JSON.parse(valAttr) : {}
    } catch { return {} }
  }


  const [chatOpen,    setChatOpen]    = useState(false)
  const [chatUnread,  setChatUnread]  = useState(0)
  const [chatOnline,  setChatOnline]  = useState<string[]>([])
  const [chatPluginAvail, setChatPluginAvail] = useState(false)
  // chatEnabled = plugin installed AND Security→Chat=true AND user chat='T'
  const _appChatOn = (svc.appProperties as any)?.others?.chat === true
  // live flag from the session poll wins over the copy saved at login
  const _userChatOn = String(liveUserFlags?.chat ?? (user as any)?.chat ?? 'F').trim().toUpperCase() === 'T'
  const chatEnabled = !isQRLogin && chatPluginAvail && _appChatOn && _userChatOn
  // Chatbot: separate from chat plugin — reads chatbot_config.enabled from server
  const [chatbotEnabled, setChatbotEnabled] = useState(false)
  const [chatbotOpen, setChatbotOpen] = useState(false)
  const primaryRef  = useRef('#0d5eaa')
  const usernameRef = useRef<string>('')
  const chatOpenRef = useRef(false)
  useEffect(() => { chatOpenRef.current = chatOpen }, [chatOpen])

  // ── Scheduler refresh listener ───────────────────────────────────────────
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail
      const target = detail?.target || 'Page'
      if (target === 'Page') {
        window.location.reload()
      } else {
        // Data refresh — reload current form data without page reload
        window.dispatchEvent(new CustomEvent('css:reloadData'))
      }
    }
    window.addEventListener('css:scheduler_refresh', handler)
    return () => window.removeEventListener('css:scheduler_refresh', handler)
  }, [])

  // ── css:closePopup — fired by closePopup() in action scripts ──────────────
  // Closes scriptPopup (openScreen popup). TabContent handles its own popup.
  useEffect(() => {
    const handler = () => setScriptPopup(null)
    window.addEventListener('css:closePopup', handler)
    return () => window.removeEventListener('css:closePopup', handler)
  }, [])

  // ── Load chatbot config — enabled if app config ON AND user.chatbot='T' ──
  useEffect(() => {
    if (!app) return
    // Read directly from auth store user — most reliable source
    const userChatbot = String(liveUserFlags?.chatbot ?? (user as any)?.chatbot ?? 'F').trim().toUpperCase()
    if (userChatbot !== 'T') { setChatbotEnabled(false); return }
    apiInstance.get(`/api/chatbot/${app}/config`)
      .then(r => { setChatbotEnabled(r.data?.config?.enabled === true) })
      .catch(() => { setChatbotEnabled(false) })
  }, [app, user, liveUserFlags?.chatbot])

  // ── Check if com.css.chat plugin is installed ───────────────────────────
  useEffect(() => {
    apiInstance.get('/api/plugins')
      .then((r: any) => {
        const list: any[] = r.data?.data ?? []
        // Chat available only when installed AND running (status !== 'Not Installed')
        // /api/plugins reports status ('Running' / 'Not Installed'), not an `installed`
        // flag — checking installed === true alone meant chat never appeared for anyone
        setChatPluginAvail(list.some((p: any) => p.id === 'com.css.chat' &&
          (p.installed === true || (p.status != null && !/not\s*installed|disabled|stopped/i.test(String(p.status))))))
      })
      .catch(() => setChatPluginAvail(false))
  }, [])

  // ── Persistent chat WebSocket — stays connected regardless of panel open state ─
  const chatWsRef = useRef<WebSocket | null>(null)
  useEffect(() => {
    if (!app || !token || !chatEnabled) return
    // Request browser notification permission
    if ('Notification' in window && Notification.permission !== 'denied') {
      Notification.requestPermission()
    }
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${window.location.host}/ws/chat?app=${app}&token=${token}`)
    chatWsRef.current = ws
    ws.onopen  = () => console.log('[chat-ws] connected, user:', usernameRef.current)
    ws.onerror = (e) => console.error('[chat-ws] error', e)
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data)
        if (msg.type === 'connected') {
          // Load initial online list via API
          apiInstance.post(`/api/plugins/${app}/com.css.chat/execute`,
            { action: 'CHAT.ONLINE', param: { app } })
            .then((r: any) => setChatOnline(r.data?.data || []))
            .catch(() => {})
        } else if (msg.type === 'presence') {
          setChatOnline(prev => msg.status === 'online'
            ? [...new Set([...prev, msg.username])]
            : prev.filter((u: string) => u !== msg.username))
        } else if (msg.type === 'notification_refresh') {
          // Scheduler pushed a notification — trigger a bell re-poll
          window.dispatchEvent(new CustomEvent('css:notification_refresh'))
        } else if (msg.type === 'scheduler_refresh') {
          // Scheduler pushed a page/data refresh command
          window.dispatchEvent(new CustomEvent('css:scheduler_refresh', {
            detail: { target: msg.target || 'Page', form: msg.form || null }
          }))
        } else if (msg.type === 'message' && msg.sender !== usernameRef.current) {
          console.log('[chat-ws] new msg from', msg.sender, 'chatOpen:', chatOpenRef.current)
          setChatUnread(n => n + 1)
          // In-app toast
          toast(
            (t) => (
              <div style={{ display:'flex', alignItems:'center', gap:10, cursor:'pointer' }}
                onClick={() => { setChatOpen(true); setChatUnread(0); toast.dismiss(t.id) }}>
                <div style={{ width:36, height:36, borderRadius:'50%', background:primaryRef.current,
                  color:'#fff', display:'flex', alignItems:'center', justifyContent:'center',
                  fontWeight:700, fontSize:14, flexShrink:0 }}>
                  {msg.sender?.[0]?.toUpperCase()}
                </div>
                <div>
                  <div style={{ fontWeight:700, fontSize:13 }}>{msg.sender}</div>
                  <div style={{ fontSize:12, color:'#6b7280', maxWidth:200,
                    overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                    {msg.message}
                  </div>
                </div>
              </div>
            ),
            { duration: 4000, position: 'bottom-left',
              style: { background:'#fff', color:'#111',
                border:'1px solid #e5e7eb', padding:'10px 14px',
                boxShadow:'0 4px 16px rgba(0,0,0,.14)',
                borderLeft:`4px solid ${primaryRef.current}` } }
          )
          // Browser notification — only when app tab is not focused
          if ('Notification' in window && Notification.permission === 'granted'
              && (document.hidden || !document.hasFocus())) {
            try {
              const n = new Notification(`💬 ${msg.sender}`, {
                body: msg.message,
                icon: svc.profile?.logoPath || '/app/clogo.png',
                badge: svc.profile?.logoPath || '/app/clogo.png',
                tag: `css-chat-${msg.room_id}`,
                requireInteraction: false,
              })
              n.onclick = () => { window.focus(); setChatOpen(true); setChatUnread(0); n.close() }
            } catch (e) {
              console.warn('[chat] browser notification failed:', e)
            }
          } else {
          }
        }
      } catch {}
    }
    ws.onclose = () => { chatWsRef.current = null }
    return () => { ws.close(); chatWsRef.current = null }
  }, [app, token, chatEnabled])

  // ── Notification subscription ─────────────────────────────────────────────
  const notifShownRef = useRef(false)

  const showNotifToast = (rows: any[]) => {
    const count = rows.length
    toast(
      (t) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}
          onClick={() => { setNotifOpen(true); toast.dismiss(t.id) }}>
          <span style={{ fontSize: 22 }}>🔔</span>
          <div>
            <div style={{ fontWeight: 700, fontSize: 13 }}>
              {count} pending notification{count > 1 ? 's' : ''}
            </div>
            <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>Tap to view</div>
          </div>
        </div>
      ),
      { duration: 6000, position: 'top-right',
        style: { background: '#fff', color: '#111',
          border: '1px solid #e5e7eb', padding: '10px 14px',
          boxShadow: '0 4px 16px rgba(0,0,0,.14)',
          borderLeft: `4px solid ${primary}` } }
    )
  }

  const showMobilePopup = (rows: any[]) => {
    // On mobile show the most recent notification as a slide-up popup
    if (rows.length > 0) setNotifPopup(rows[0])
  }

  useEffect(() => {
    // Skip notification setup entirely when notifications disabled in app settings
    if ((svc.appProperties as any)?.others?.notifications === false) return
    // Request browser notification permission immediately on mount
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission()
    }
    // Seed from already-loaded notifications (first poll may have fired before mount)
    if (svc.latestNotifications?.length > 0) {
      setNotifications(svc.latestNotifications); setNotifTotal(svc.notificationTotal)
      if (!notifShownRef.current) {
        notifShownRef.current = true
        if (isMobile) showMobilePopup(svc.latestNotifications)
        else showNotifToast(svc.latestNotifications)
      }
    }

    const unsub = svc.notificationSubject.subscribe((rows: any[]) => {
      setNotifications(rows); setNotifTotal(svc.notificationTotal)
      if (!notifShownRef.current && rows.length > 0) {
        notifShownRef.current = true
        if (isMobile) showMobilePopup(rows)
        else showNotifToast(rows)
      }
    })
    return () => { if (typeof unsub === 'function') unsub() }
  }, [])

  // ── Favourites (per user + per app, persisted locally) ──────────────────────
  const favStoreKey = `css_favs_${app || ''}_${user?.username || ''}`
  const [favs, setFavs] = useState<string[]>(() => {
    try { const r = localStorage.getItem(favStoreKey); return r ? JSON.parse(r) : [] } catch { return [] }
  })
  useEffect(() => {
    try { const r = localStorage.getItem(favStoreKey); setFavs(r ? JSON.parse(r) : []) } catch { setFavs([]) }
  }, [favStoreKey])
  const toggleFav = useCallback((key: string) => {
    setFavs(prev => {
      const next = prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
      try { localStorage.setItem(favStoreKey, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
  }, [favStoreKey])
  // Recently opened screens (per app + user, newest first) — shown on the home dashboard
  const recentStoreKey = `css_recent_${app || ''}_${user?.username || ''}`
  const [recents, setRecents] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(recentStoreKey) || '[]') } catch { return [] }
  })
  // How often each screen was opened (per app + user) — drives "Most used" on the home dashboard
  const usageStoreKey = `css_usage_${app || ''}_${user?.username || ''}`
  const [usage, setUsage] = useState<Record<string, number>>(() => {
    try { return JSON.parse(localStorage.getItem(usageStoreKey) || '{}') } catch { return {} }
  })
  const recordRecentRef = useRef<(key: string) => void>(() => {})
  recordRecentRef.current = (key: string) => {
    setRecents(prev => {
      const next = [key, ...prev.filter(k => k !== key)].slice(0, 8)
      try { localStorage.setItem(recentStoreKey, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
    setUsage(prev => {
      const next = { ...prev, [key]: (prev[key] || 0) + 1 }
      try { localStorage.setItem(usageStoreKey, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
  }
  // Favourites section expand/collapse (persisted)
  const favCollapseKey = `css_favs_collapsed_${app || ''}_${user?.username || ''}`
  const [favsOpen, setFavsOpen] = useState<boolean>(() => {
    try { return localStorage.getItem(favCollapseKey) !== '1' } catch { return true }
  })
  const toggleFavsOpen = useCallback(() => {
    setFavsOpen(prev => {
      const next = !prev
      try { localStorage.setItem(favCollapseKey, next ? '0' : '1') } catch { /* ignore */ }
      return next
    })
  }, [favCollapseKey])
  // Flatten the menu tree to its leaves so favourites can be resolved to clickable items.
  const flattenLeaves = useCallback((items: MenuItem[]): MenuItem[] => {
    const out: MenuItem[] = []
    const walk = (list: MenuItem[]) => list.forEach(it => {
      if ((it.children?.length ?? 0) > 0) walk(it.children!)
      else out.push(it)
    })
    walk(items)
    return out
  }, [])
  const menuLeaves = useMemo(() => flattenLeaves(menu), [menu, flattenLeaves])
  const favItems = favs
    .map(k => menuLeaves.find(l => favKey(l) === k))
    .filter((x): x is MenuItem => !!x)
  const recentItems = recents
    .map(k => menuLeaves.find(l => favKey(l) === k))
    .filter((x): x is MenuItem => !!x)
  // Top 8 by open count; only screens still in this user's menu
  const mostUsedItems = menuLeaves
    .filter(l => (usage[favKey(l)] || 0) > 0)
    .sort((a, b) => (usage[favKey(b)] || 0) - (usage[favKey(a)] || 0))
    .slice(0, 8)


  useEffect(() => {
    const h = () => setIsMobile(window.innerWidth <= 900)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  const [appTitle, setAppTitle] = useState(app || '')
  const [paramOpen, setParamOpen] = useState(false)
  // reopened from the sidebar gear (not the login flow) → the window offers Cancel / Esc
  const [paramCancelable, setParamCancelable] = useState(false)
  const [paramAuto, setParamAuto] = useState(false)
  const [parameters, setParameters] = useState<any[]>([])
  const [searchText, setSearchText] = useState('')
  const [searchResults, setSearchResults] = useState<any[]>([])
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchHi, setSearchHi] = useState(0)            // keyboard-highlighted result (↑ ↓ Enter)
  const searchListRef = useRef<HTMLDivElement>(null)
  const [varTick, setVarTick] = useState(0)

  // ── User-menu / confirm-dialog state ──────────────────────────────────────
  // The topbar avatar opens UserMenu (popover with Change Password / Logout /
  // Version). Logout and "change app parameters" both go through ConfirmDialog
  // so destructive actions need explicit confirmation. ChangePassword opens
  // its own dialog with old/new/confirm fields.
  const [userMenuOpen,    setUserMenuOpen]    = useState(false)
  // Calculator: Alt+C → Windows Calculator (built-in elsewhere); Alt+Shift+C → built-in on any system
  const [calcOpen, setCalcOpen] = useState(false)
  useEffect(() => {
    const isWindows = /Windows NT/i.test(navigator.userAgent)
    const openSystemCalc = () => {
      // via a hidden frame — opening ms-calculator: from the page itself can fire 'beforeunload'
      // (like mailto: links), and that would sign the user out
      const f = document.createElement('iframe')
      f.style.display = 'none'; f.src = 'ms-calculator:'
      document.body.appendChild(f)
      setTimeout(() => f.remove(), 2000)
      toast('Opening Calculator…  (Alt+Shift+C: built-in calculator)', { icon: '🧮', duration: 2500 })
    }
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || (e.key || '').toLowerCase() !== 'c' && e.code !== 'KeyC') return
      e.preventDefault()
      if (e.shiftKey || !isWindows) setCalcOpen(o => !o)
      else openSystemCalc()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  // ── Topbar search focus shortcut: Ctrl+K or / ─────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (document.activeElement as HTMLElement)?.tagName?.toLowerCase()
      const isEditing = tag === 'input' || tag === 'textarea' || (document.activeElement as HTMLElement)?.isContentEditable
      // Ctrl+K (or Cmd+K on Mac) — always focus topbar search + open dropdown
      if (e.key === 'k' && (e.ctrlKey || e.metaKey) && !e.altKey) {
        e.preventDefault()
        const el = document.getElementById('css-topbar-search') as HTMLInputElement | null
        if (el) { el.focus(); el.select() }
        // Load all visible menu items into dropdown when search is empty
        setSearchText(t => {
          const q = t.trim()
          if (!q) {
            const all = (svc.rawMenu || [])
              .filter((r: any) => r.visible === 'T' && r.pagetype !== 'head')
              .sort((a: any, b: any) => String(a.caption ?? '').localeCompare(String(b.caption ?? '')))
            setSearchResults(all); setSearchHi(0); setSearchOpen(true)
          } else {
            setSearchOpen(true)
          }
          return t
        })
      }
      // / key — focus topbar search only when not in an editable field
      if (e.key === '/' && !e.ctrlKey && !e.altKey && !e.metaKey && !isEditing) {
        e.preventDefault()
        const el = document.getElementById('css-topbar-search') as HTMLInputElement | null
        if (el) { el.focus(); el.select() }
        setSearchText(t => {
          const q = t.trim()
          if (!q) {
            const all = (svc.rawMenu || [])
              .filter((r: any) => r.visible === 'T' && r.pagetype !== 'head')
              .sort((a: any, b: any) => String(a.caption ?? '').localeCompare(String(b.caption ?? '')))
            setSearchResults(all); setSearchHi(0); setSearchOpen(true)
          } else {
            setSearchOpen(true)
          }
          return t
        })
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [svc])

  // Developer Mode (css-app → css-dev handoff): css-dev's 2FA step, when it applies
  const [devMfa, setDevMfa] = useState<MfaChallenge | null>(null)
  // Switch Application: pick another application → sign out here → its login page (username filled in)
  const [switchOpen, setSwitchOpen]   = useState(false)
  const [switchApps, setSwitchApps]   = useState<{ lable: string }[] | null>(null)
  const [switchQ, setSwitchQ]         = useState('')
  const openSwitchApp = () => {
    setSwitchOpen(true); setSwitchQ(''); setSwitchApps(null); setSwitchTarget(null); setSwitchPwd(''); setSwitchErr(null); setSwitchMfa(null)
    ;(svc as any).getAppList().then(({ apps }: any) => setSwitchApps(apps ?? [])).catch(() => setSwitchApps([]))
  }
  // step 2: password (and 2FA) for the chosen application, checked BEFORE leaving this one
  const [switchTarget, setSwitchTarget] = useState<string | null>(null)
  const [switchPwd, setSwitchPwd]       = useState('')
  const [switchErr, setSwitchErr]       = useState<string | null>(null)
  const [switchBusy, setSwitchBusy]     = useState(false)
  const [switchMfa, setSwitchMfa]       = useState<MfaChallenge | null>(null)
  const switchUser = String(svc.variables?.username ?? (user as any)?.username ?? '')
  /** signed in to the target: close this session, then the target opens (its login rules finish invisibly) */
  const finishSwitch = async (target: string, data: any) => {
    try { if (app) await logoutApp(app) } catch { /* never block */ }
    svc.logout(); logout()
    try {
      sessionStorage.setItem('css-app-appname', target)
      sessionStorage.setItem('css-app-switch', JSON.stringify({ app: target, data }))   // single use, read by the login page
    } catch { /* ignore */ }
    window.location.href = `/app/${encodeURIComponent(target)}?switch=1`
  }
  const switchSignIn = async () => {
    if (!switchTarget || !switchPwd) return
    setSwitchBusy(true); setSwitchErr(null)
    try {
      // plain request: no session token of THIS app, no auto-logout interceptors
      const r = await fetch(`/api/app-users/${encodeURIComponent(switchTarget)}/login`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...csrfHeader() }, body: JSON.stringify({ username: switchUser, password: switchPwd }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok || (!data?.token && !data?.mfaRequired)) { setSwitchErr(data?.message || data?.error || `Sign-in failed (${r.status})`); return }
      if (data.mfaRequired) { setSwitchMfa({ app: switchTarget, username: data.user?.username ?? switchUser, stage: data.mfaStage, mfaToken: data.mfaToken } as MfaChallenge); return }
      await finishSwitch(switchTarget, data)
    } catch (e: any) { setSwitchErr(e?.message || 'Sign-in failed') }
    finally { setSwitchBusy(false) }
  }
  /** Open css-dev in a new tab, signed in as this user (one-time code; css-dev's 2FA applies). */
  const openDevTab = (data: { handoffCode: string; devUrl?: string | null }) => {
    const base = (data.devUrl || `${window.location.origin}/develop/`).replace(/\/?$/, '/')
    const url = `${base}login?handoff=${encodeURIComponent(data.handoffCode)}&app=${encodeURIComponent(String(svc.appName || ''))}`
    const win = window.open(url, '_blank')
    if (!win) {   // popup blocked — let the user open it with a click
      toast((t) => (
        <span>css-dev is ready —{' '}
          <a href={url} target="_blank" rel="noopener noreferrer" onClick={() => toast.dismiss(t.id)} style={{ fontWeight: 700 }}>Open css-dev</a>
        </span>
      ), { duration: 55_000 })
    }
  }
  const startDeveloperMode = async () => {
    try {
      const { data } = await apiInstance.post(`/api/app-users/${svc.appName}/dev-handoff`, {})
      if (data?.mfaRequired) {
        setDevMfa({ app: svc.appName, username: data.user?.username ?? '', stage: data.mfaStage, mfaToken: data.mfaToken } as MfaChallenge)
        return
      }
      if (data?.handoffCode) openDevTab(data)
    } catch (e: any) {
      toast.error(e?.response?.data?.message || e?.message || 'Developer Mode is not available')
    }
  }
  const [, setThemeKey]        = useState(0)  // forces re-render on theme change
  const [logoutConfirm,   setLogoutConfirm]   = useState(false)
  const [paramConfirm,    setParamConfirm]    = useState(false)
  const [privacyOpen,     setPrivacyOpen]     = useState(false)
  const [changePwdOpen,   setChangePwdOpen]   = useState(false)
  const [pwdForced,       setPwdForced]       = useState(false)
  const [notifications,   setNotifications]   = useState<any[]>([])
  // badge = all pending on the server (the list itself is capped at maxNotifications)
  const [notifTotal, setNotifTotal] = useState(0)
  const notifCount = Math.max(notifTotal, notifications.length)
  /** remove one card by its id (not its list position — a poll may have reordered the list) */
  const dropNotif = (n: any) => {
    const id = String(n?.id ?? n?.notification_id)
    setNotifications(prev => prev.filter(x => String(x.id ?? x.notification_id) !== id))
    setNotifTotal(t => Math.max(0, t - 1))
  }
  // the scheduler's WebSocket push (notification_refresh) → re-poll now instead of in 30 s
  useEffect(() => {
    const onPush = () => svc.refreshNotifications()
    window.addEventListener('css:notification_refresh', onPush)
    return () => window.removeEventListener('css:notification_refresh', onPush)
  }, [svc])
  const [notifOpen,       setNotifOpen]       = useState(false)
  const avatarRef = useRef<HTMLDivElement>(null)

  // App-wise theme: key = css_theme_{appName}, fallback = css_theme_primary
  const themeKey2 = app ? `css_theme_${app}` : 'css_theme_primary'
  const storedTheme = localStorage.getItem(themeKey2) || localStorage.getItem('css_theme_primary')
  if (storedTheme) { (window as any).__cssAppPrimary = storedTheme }
  const primary = storedTheme || svc.profile?.theme?.light?.primary || '#0d5eaa'
  document.documentElement.style.setProperty('--css-primary', primary)
  applyGridHeadVars(primary)   // grid header text dark/white + dividers for this theme
  primaryRef.current  = primary
  usernameRef.current = user?.username || ''
  const secondary = svc.profile?.theme?.light?.secondary || '#006F8E'
  // Published like the primary so form scripts and CSS can use the theme's second colour
  document.documentElement.style.setProperty('--css-secondary', secondary)
  ;(window as any).__cssAppSecondary = secondary
  // customTheme: check variables first (app parameter), fallback to profile setting
  const _ctProfile = (svc.profile as any)?.customTheme
  const _ctVars    = (svc as any).variables?.customTheme
  const _ctRaw     = (_ctProfile === true || _ctProfile === 'true') ? _ctProfile : _ctVars
  const customTheme = _ctRaw === true || _ctRaw === 'true' || _ctRaw === 1 || _ctRaw === '1'
  // Apply class directly during render (not in useEffect) so it is always in sync
  if (customTheme) document.documentElement.classList.add('css-custom-theme')
  else document.documentElement.classList.remove('css-custom-theme')

  // Active page name = active tab's pageName (for menu highlight)
  // (a page tab's key is "composite:<name>" — the menu item matches on its name)
  const activePageName = tabs.find(t => t.id === activeTabId)?.pageName?.replace(/^composite:/, '') ?? null
  // Session locked: session_logout === '1' → show the "Session Closed" screen
  // (the menu is also emptied by loadMenu's 'Lock' branch).
  const locked = String((svc.variables as any)?.session_logout ?? '') === '1'

  // ── On mount ─────────────────────────────────────────────────────────────
  useLayoutEffect(() => {
    const params = svc.appProperties?.parameters ?? []
    if (params.length > 0) {
      setParameters(params)
      // Only an explicit application === 'F' auto-resolves to the first option.
      // 'T', blank, or a not-yet-hydrated user all show the Parameter window
      // (the safe default — never silently skip the window for a 'T' user).
      const appFlag = String((user as any)?.application ?? '').trim().toUpperCase()
      setParamAuto(appFlag === 'F')
      setParamCancelable(false)
      setParamOpen(true)
    } else {
      setMenuLoading(true)
      svc.loadMenu().finally(() => setMenuLoading(false))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svc.appProperties])

  // ── Login Session (slogin) saved → open session + load full menu ───────────
  // When the POS session is gated (usersessionlogin on, session_status='None'),
  // loadMenu shows ONLY the slogin screen. Saving that screen must flip the
  // session to 'Open' and reload so the full menu appears.
  useEffect(() => {
    const off = on('onFormSaved', (pageName: string) => {
      const name = String(pageName ?? '').trim().toLowerCase()
      // The Login Session screen is loaded by its pagecat, so the form's
      // schema.name is 'slogin'. (Match that directly; also accept a menu node
      // whose pagecat is 'slogin' as a fallback.)
      const isSlogin =
        name === 'slogin' ||
        (svc.rawMenu ?? []).some((m: any) =>
          String(m.pagecat ?? '').trim().toLowerCase() === 'slogin' &&
          String(m.name ?? '').trim().toLowerCase() === name)
      if (isSlogin && svc.sessionStatus?.() !== 'Open') {
        setMenuLoading(true)
        svc.sessionLogin().finally(() => setMenuLoading(false))
        // Close the Login Session form/tab now that the session is open.
        setTabs(prev => {
          const isLoginTab = (t: any) => {
            const pn = String(t.pageName ?? '').trim().toLowerCase()
            return pn === 'slogin' || pn === name
          }
          const next = prev.filter(t => !isLoginTab(t))
          setActiveTabId(curr => {
            const wasActiveLogin = prev.some(t => t.id === curr && isLoginTab(t))
            if (!wasActiveLogin) return curr
            return next.length ? next[0].id : null
          })
          return next
        })
      }

      // ── Logout Session (slogou) saved → end session + log out ───────────────
      const isSlogou =
        name === 'slogou' ||
        (svc.rawMenu ?? []).some((m: any) =>
          String(m.pagecat ?? '').trim().toLowerCase() === 'slogou' &&
          String(m.name ?? '').trim().toLowerCase() === name)
      if (isSlogou) {
        (async () => {
          try { if (app) await logoutApp(app) } catch { /* ignore */ }
          const lastApp = sessionStorage.getItem('css-app-appname') || app
          svc.logout(); logout(); window.location.href = lastApp ? `/app/${lastApp}` : '/app/login'
        })()
      }
    })
    return off
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svc])

  // ── App title ─────────────────────────────────────────────────────────────
  useEffect(() => {
    const raw = svc.appProperties?.general?.applicationTitle || app || ''
    const vars = svc.variables as Record<string, any>
    const title = raw.replace(/\{([a-zA-Z_][a-zA-Z0-9_.]*)\}/g, (_: string, k: string) => {
      const v = vars[k]; return v != null ? String(v) : ''
    })
      // Before the parameters are chosen the {company}/{branch} tokens are empty, which
      // left "Accounts:-" — drop separators left dangling at the end and double spaces.
      .replace(/\s{2,}/g, ' ')
      .replace(/[\s:;,|/\\\-–—]+$/, '')
      .trim()
    setAppTitle(title || app || '')
  }, [svc.appProperties, app, varTick])

  // ── After params resolved ─────────────────────────────────────────────────
  const handleParamOk = useCallback(() => {
    setParamOpen(false)
    setVarTick(t => t + 1)
    // ── Reset all open tabs to fresh state ────────────────────────────────────
    // Parameters drive variables that are referenced in form schemas (titles,
    // SQL params, validation expressions, etc). Existing FormService instances
    // captured the old values, so we regenerate each tab's id which forces
    // React to unmount the previous FormPreview/FormService tree and mount a
    // fresh one. The page schema is preserved so the user keeps their tab
    // list — only the form's runtime state (values, errors, edits) resets.
    setTabs(prev => {
      if (prev.length === 0) return prev
      const newTabs = prev.map(t => ({
        ...t,
        id: `tab_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      }))
      // Preserve the active tab by index (the id changed, so we can't match by id)
      setActiveTabId(currId => {
        if (!currId) return currId
        const idx = prev.findIndex(t => t.id === currId)
        return idx >= 0 ? newTabs[idx].id : null
      })
      return newTabs
    })
    setMenuLoading(true)
    svc.loadMenu().finally(() => setMenuLoading(false))
  }, [svc])

  // ── Menu click → open or focus tab ───────────────────────────────────────
  // ── Open a page as a new tab (used by colLink click in ReportViewer) ──────────
  const openPageTab = useCallback(async (ltype: string, name: string, params: Record<string,any>, _popUp: boolean, _refOnClose: boolean, lcate?: string) => {
    const existing = tabs.find(t => t.pageName === name)
    console.debug('[openPageTab]', { name, tabCount: tabs.length, existing: !!existing, tabPageNames: tabs.map(t=>t.pageName) })
    if (existing) {
      // If the link carries specific params (e.g. from a report row link with lcate='load'),
      // update the existing tab so it loads the linked record — don't just focus a stale form.
      if (lcate && Object.keys(params).length > 0) {
        setTabs(prev => prev.map(t =>
          t.id === existing.id
            ? { ...t, lcate, linkParams: params, loadKey: `${Date.now()}` }
            : t
        ))
      }
      setActiveTabId(existing.id)
      return
    }
    // Check if draft exists for this page
    // Read from sessionStorage directly to avoid stale closure
    let sessionDraft: Record<string, any> = {}
    try { sessionDraft = JSON.parse(sessionStorage.getItem('css_draft_store') ?? '{}') } catch {}
    const draftValues = draftStore[name] ?? sessionDraft[name]
    const hasDraft = (ltype === 'screen' || ltype === 'form') && !!draftValues
    console.debug('[draft:open]', { name, ltype, hasDraft, draftStoreKeys: Object.keys(draftStore), sessionKeys: Object.keys(sessionDraft) })
    const openTab = (draftValues?: Record<string, any>) => {
      const tabId = `tab_${Date.now()}`
      setTabs(prev => [...prev, {
        id: tabId, pageName: name, caption: name,
        pagetype: ltype === 'report' ? 'Report' : 'Screen',
        page: null, loading: true, lcate, linkParams: params,
        draft: draftValues,
      }])
      setActiveTabId(tabId)
      // Clear draft from store after loading
      if (draftValues) setDraftStore(prev => {
        const n = { ...prev }; delete n[name]
        try { sessionStorage.setItem('css_draft_store', JSON.stringify(n)) } catch {}
        return n
      })
      svc.loadPage(name, ltype === 'report' ? 'report' : 'screen')
        .then(page => setTabs(prev => prev.map(t => t.id === tabId ? { ...t, page, loading: false, caption: page?.caption || page?.rcaption || name } : t)))
        .catch(() => {
          toast.error(`Failed to load "${name}"`)
          setTabs(prev => prev.filter(t => t.id !== tabId))
          setActiveTabId((prev: string | null) => prev === tabId ? null : prev)
        })
    }

    if (hasDraft) {
      // Sync sessionStorage draft into draftStore if needed
      if (!draftStore[name] && sessionDraft[name]) {
        setDraftStore(prev => ({ ...prev, [name]: sessionDraft[name] }))
      }
      setDraftConfirm({
        pageName: name,
        onYes: () => { setDraftConfirm(null); openTab(draftValues) },
        onNo:  () => {
          // Clear draft from both stores
          setDraftStore(prev => { const n = { ...prev }; delete n[name]; try { sessionStorage.setItem('css_draft_store', JSON.stringify(n)) } catch {}; return n })
          setDraftConfirm(null); openTab()
        },
      })
    } else {
      openTab()
    }
  }, [svc, tabs, draftStore])

  // Let action/expression scripts open a screen/report as a tab via
  // ── Default page from login state (defaultpage user setting) ────────────────
  const location = useLocation()
  const defaultPageHandled = useRef(false)
  useEffect(() => {
    if (defaultPageHandled.current) return
    const dp = (location.state as any)?.defaultPage
    if (!dp?.type || !dp?.name) return
    defaultPageHandled.current = true
    // Same permissions as the menu: open the default page only if the user may open that screen
    // (unrestricted users, or view / new access for it)
    const perms = (svc as any).getScreenPerms?.(String(dp.name))
    if (perms && !perms.canView && !perms.canNew) {
      toast.error(`Default page "${dp.name}" is not in your permissions — ask the administrator.`)
      return
    }
    // Wait a tick for openPageTab to be ready
    setTimeout(() => {
      const ltypeMap: Record<string, string> = {
        form: 'screen', report: 'report', cview: 'report', dashboard: 'dashboard'
      }
      const ltype = ltypeMap[dp.type] ?? 'screen'
      openPageTab(ltype, dp.name, {}, false, false)
    }, 300)
  }, [location.state, openPageTab])

  // form.openReport(name, params) / form.openScreen(...) / form.navigate(...).
  useEffect(() => {
    svc.onOpenPage = async (ltype: 'screen' | 'report', name: string, params: Record<string, any> = {}, popUp?: boolean, popupSize?: { width?: number; height?: number }) => {
      const hasParams = params && Object.keys(params).length > 0
      if (popUp) {
        try {
          const page = await svc.loadPage(name, ltype === 'report' ? 'report' : 'screen')
          if (ltype === 'report' && page?.paramData) {
            page.paramData = page.paramData.map((p: any) => {
              const k = Object.keys(params).find(pk =>
                pk.toLowerCase() === (p.paramName ?? '').toLowerCase()
              )
              return { ...p, paramDefaultValue: k ? params[k] : p.paramDefaultValue }
            })
          }
          setScriptPopup({ page, params, ltype, popupWidth: popupSize?.width, popupHeight: popupSize?.height })
        } catch {
          toast.error(`Failed to open "${name}"`)
        }
        return
      }
      // For reports with params: pass as linkParams so ReportViewer uses feedParams+autoRun (no filter popup)
      // For screens with params: use lcate='load' to open a specific record
      const lcate = hasParams ? (ltype === 'report' ? 'notif' : 'load') : undefined
      void openPageTab(ltype, name, params, false, false, lcate)
    }
    return () => { svc.onOpenPage = undefined }
  }, [svc, openPageTab])

  // Module dashboard tab (first-level accordion expanded) and its page cards
  useEffect(() => {
    const onModule = (e: Event) => {
      const it = (e as CustomEvent).detail as MenuItem
      if (!it?.name) return
      const id = `mod_${it.name}`
      setTabs(prev => prev.some(t => t.id === id) ? prev : [...prev, {
        id, pageName: `__module__${it.name}`, caption: it.caption || it.name, pagetype: 'Module',
        page: { _module: it, caption: it.caption || it.name }, loading: false,
      }])
      setActiveTabId(id)
    }
    window.addEventListener('css:openModuleDash', onModule)
    // full Notifications view (main dashboard card → item / View all)
    const onNotifView = (e: Event) => {
      const focusId = (e as CustomEvent).detail?.focusId as string | undefined
      const id = 'notif_view'
      setTabs(prev => prev.some(t => t.id === id)
        ? prev.map(t => t.id === id ? { ...t, page: { ...t.page, focusId }, loadKey: `nv_${Date.now()}` } : t)
        : [...prev, { id, pageName: '__notifications__', caption: 'Notifications', pagetype: 'Notifications',
            page: { _notifView: true, focusId, caption: 'Notifications' }, loading: false, loadKey: `nv_${Date.now()}` }])
      setActiveTabId(id)
    }
    window.addEventListener('css:openNotifView', onNotifView)
    return () => {
      window.removeEventListener('css:openModuleDash', onModule)
      window.removeEventListener('css:openNotifView', onNotifView)
    }
  }, [])
  const handleSelectMenu = useCallback(async (item: MenuItem) => {
    if ((item.children?.length ?? 0) > 0) return
    recordRecentRef.current(favKey(item))
    if (item.pagetype === 'external') {
      window.open(item.url, '_blank', 'noopener,noreferrer'); return
    }


    // Composite page — config lives in the menu item's pagedata; no loadPage.
    if (item.pagetype === 'Dashboard') {
      const pageName = item.pagecat || item.name
      const existing = tabs.find(t => t.pageName === pageName)
      if (existing) { setActiveTabId(existing.id); return }
      const tabId = `tab_${Date.now()}`
      setTabs(prev => [...prev, {
        id: tabId, pageName, caption: item.caption || pageName, pagetype: 'Dashboard',
        page: { _dashboard: true, _dashboardId: item.pagedata || undefined, caption: item.caption || pageName },
        loading: false,
      }])
      setActiveTabId(tabId)
      return
    }

    if (item.pagetype === 'cView') {
      // Use item.name (unique per menu item) so each cView gets its own tab
      // item.pagedata holds the specific viewId to open
      const pageName = item.name
      const existing = tabs.find(t => t.pageName === pageName)
      if (existing) { setActiveTabId(existing.id); return }
      const tabId = `tab_${Date.now()}`
      setTabs(prev => [...prev, {
        id: tabId, pageName, caption: item.caption || item.name, pagetype: 'cView',
        page: { _cview: true, _viewId: item.pagedata || undefined, caption: item.caption || item.name },
        loading: false,
      }])
      setActiveTabId(tabId)
      return
    }

    if (item.pagetype === 'Composite') {
      // own key: pagecat of a page = its name, which a SCREEN tab can also have — opening
      // page "customer" just focused the open "customer" screen (and the other way round)
      const pageName = `composite:${item.name || item.pagecat}`
      let cfg: any = {}
      try { cfg = item.pagedata ? JSON.parse(item.pagedata) : {} } catch { cfg = {} }
      const existing = tabs.find(t => t.pageName === pageName)
      if (existing) {
        // the page was changed in the designer (a newer menu) → the open tab shows the new layout
        const oldCfg = (existing as any).page?._composite
        if (JSON.stringify(oldCfg ?? {}) !== JSON.stringify(cfg))
          setTabs(prev => prev.map(t => t.id === existing.id ? { ...t, page: { ...(t as any).page, _composite: cfg } } : t))
        setActiveTabId(existing.id); return
      }
      const tabId = `tab_${Date.now()}`
      const compositeCaption = item.caption || item.name || item.pagecat
      setTabs(prev => [...prev, {
        id: tabId, pageName, caption: compositeCaption, pagetype: 'Composite',
        page: { _composite: cfg, caption: compositeCaption }, loading: false,
      }])
      setActiveTabId(tabId)
      // Track active page for CompositePage
      if (svc.appName) {
        apiInstance.post(`/api/app-users/${svc.appName}/activepage`, { page: compositeCaption }).catch(() => {})
      }
      return
    }

    if (!item.pagecat) return
    const pageName = item.pagecat || item.name

    // If already open — just focus
    const existing = tabs.find(t => t.pageName === pageName)
    if (existing) { setActiveTabId(existing.id); return }

    // Check draft
    let sessionDraft2: Record<string, any> = {}
    try { sessionDraft2 = JSON.parse(sessionStorage.getItem('css_draft_store') ?? '{}') } catch {}
    const isFormPage = item.pagetype === 'Screen' || item.pagetype === 'Form' || (!item.pagetype)
    const hasDraftMenu = isFormPage && !!(draftStore[pageName] ?? sessionDraft2[pageName])
    const draftValsMenu = draftStore[pageName] ?? sessionDraft2[pageName]
    console.debug('[draft:menuopen]', { pageName, hasDraftMenu, draftKeys: Object.keys(draftStore), sessionKeys: Object.keys(sessionDraft2) })

    if (hasDraftMenu) {
      // Sync sessionStorage draft into draftStore if needed
      if (!draftStore[pageName] && sessionDraft2[pageName]) {
        setDraftStore(prev => ({ ...prev, [pageName]: sessionDraft2[pageName] }))
      }
      setDraftConfirm({
        pageName,
        onYes: () => {
          setDraftConfirm(null)
          // Clear draft
          setDraftStore(prev => { const n = { ...prev }; delete n[pageName]; try { sessionStorage.setItem('css_draft_store', JSON.stringify(n)) } catch {}; return n })
          // Open tab with draft values
          const tabId2 = `tab_${Date.now()}`
          setTabs(prev => [...prev, { id: tabId2, pageName, caption: item.caption || pageName, pagetype: item.pagetype, page: null, loading: true, draft: draftValsMenu }])
          setActiveTabId(tabId2)
          svc.loadPage(pageName, 'screen').then(page => setTabs(prev => prev.map(t => t.id === tabId2 ? { ...t, page, loading: false, caption: page?.caption || item.caption || pageName } : t))).catch(() => {})
        },
        onNo: () => {
          setDraftStore(prev => { const n = { ...prev }; delete n[pageName]; try { sessionStorage.setItem('css_draft_store', JSON.stringify(n)) } catch {}; return n })
          setDraftConfirm(null)
          const tabId2 = `tab_${Date.now()}`
          setTabs(prev => [...prev, { id: tabId2, pageName, caption: item.caption || pageName, pagetype: item.pagetype, page: null, loading: true }])
          setActiveTabId(tabId2)
          svc.loadPage(pageName, 'screen').then(page => setTabs(prev => prev.map(t => t.id === tabId2 ? { ...t, page, loading: false, caption: page?.caption || item.caption || pageName } : t))).catch(() => {})
        },
      })
      return
    }

    // Create new tab in loading state
    const tabId = `tab_${Date.now()}`
    const newTab: PageTab = {
      id: tabId, pageName, caption: item.caption || pageName,
      pagetype: item.pagetype, page: null, loading: true,
    }
    setTabs(prev => [...prev, newTab])
    setActiveTabId(tabId)
 

    // Load page
    try {
      const page = await svc.loadPage(pageName, (item.pagetype === 'View' || item.pagetype === 'Report') ? 'report' : 'screen')

      setTabs(prev => prev.map(t =>
        t.id === tabId
          ? { ...t, page, loading: false, caption: page?.caption || item.caption || pageName }
          : t
      ))
    } catch {
      toast.error(`Failed to load "${item.caption || pageName}"`)
      setTabs(prev => prev.filter(t => t.id !== tabId))
      setActiveTabId(prev => prev === tabId ? null : prev)
    }
  }, [svc, tabs])
  // "Open" on a module dashboard's notification — same handling as the bell's link button
  useEffect(() => {
    const onOpenNotif = (e: Event) => {
      const n = (e as CustomEvent).detail as any
      if (!n) return
      const lt = String(n.linktype || '').toLowerCase()
      if (lt === 'report' && n.link) {
        const params = n.linkvalue ? { _notifParam: n.linkvalue } : {}
        const existing = tabs.find(t => t.pageName === n.link)
        if (existing) {
          setTabs(prev => prev.map(t => t.id === existing.id ? { ...t, linkParams: params, loadKey: `notif_${Date.now()}` } : t))
          setActiveTabId(existing.id)
        } else openPageTab('report', n.link, params, false, false)
      } else if ((lt === 'screen' || lt === 'form' || lt === 'page') && n.link) {
        let params: Record<string, any> = {}; let lcate: string | undefined
        if (n.linkvalue) {
          try {
            const p = JSON.parse(n.linkvalue)
            if (p && typeof p === 'object' && p.recid) { params = { _recid: p.recid }; lcate = 'load' }
            else if (p && typeof p === 'object') { params = p; lcate = 'open' }
            else if (p !== null && p !== '') { params = { _recid: p }; lcate = 'load' }
          } catch { params = {} }
        }
        openPageTab('screen', n.link, params, false, false, lcate)
      } else if (n.url || n.link) window.open(n.url || n.link, '_blank', 'noopener,noreferrer')
    }
    window.addEventListener('css:openNotification', onOpenNotif)
    return () => window.removeEventListener('css:openNotification', onOpenNotif)
  }, [tabs, openPageTab])
  // a page card on a module dashboard opens like a menu click
  useEffect(() => {
    const onOpenItem = (e: Event) => { const it = (e as CustomEvent).detail as MenuItem; if (it?.name) handleSelectMenu(it) }
    window.addEventListener('css:openMenuItem', onOpenItem)
    return () => window.removeEventListener('css:openMenuItem', onOpenItem)
  }, [handleSelectMenu])

  // ── Close tab ─────────────────────────────────────────────────────────────
  const doCloseTab = useCallback((id: string) => {
    setTabs(prev => {
      const idx = prev.findIndex(t => t.id === id)
      const next = prev.filter(t => t.id !== id)
      setActiveTabId(curr => {
        if (curr !== id) return curr
        if (next.length === 0) return null
        return next[Math.max(0, idx - 1)].id
      })
      const closedTab = prev[idx]
      if (closedTab && svc.appName) {
        const nextActive = next.length > 0 ? next[Math.max(0, idx - 1)] : null
        const nextCaption = nextActive?.caption || nextActive?.pageName || null
        apiInstance.post(`/api/app-users/${svc.appName}/activepage`, { page: nextCaption }).catch(() => {})
      }
      return next
    })
  }, [svc])

  // first-level module collapsed in the side menu → its module dashboard tab closes too
  useEffect(() => {
    const onClose = (e: Event) => {
      const name = ((e as CustomEvent).detail as MenuItem | undefined)?.name
      if (name) doCloseTab(`mod_${name}`)
    }
    window.addEventListener('css:closeModuleDash', onClose)
    // module tab → "Back to Home": that tab closes and Home shows; other open tabs stay (tab bar)
    const onHome = (e: Event) => {
      const closeId = (e as CustomEvent).detail?.closeId as string | undefined
      if (closeId) setTabs(prev => prev.filter(t => t.id !== closeId))
      setActiveTabId(null)
    }
    window.addEventListener('css:goHome', onHome)
    return () => {
      window.removeEventListener('css:closeModuleDash', onClose)
      window.removeEventListener('css:goHome', onHome)
    }
  }, [doCloseTab])

  const handleCloseTab = useCallback((id: string) => {
    // Only show guard when closing the active tab with unsaved changes
    const isActive = id === activeTabId
    const tab2 = tabs.find(t => t.id === id)
    const isFormTab = tab2?.pagetype === 'Screen' || tab2?.pagetype === 'Form' || !tab2?.pagetype
    if (isActive && isFormTab && getActiveModified()) {
      setUnsavedGuard({
        message: 'This form has unsaved changes.',
        showDraft: isFormTab,
        onClear: () => { setUnsavedGuard(null); doCloseTab(id) },
        onDraft: () => {
          // Save draft to draftStore keyed by pageName + sessionStorage
          const tab = tabs.find(t => t.id === id)
          if (tab) {
            const vals = getActiveFormValues()
            console.debug('[draft:save]', { pageName: tab.pageName, valKeys: Object.keys(vals), modified: document.querySelector('[data-form-save-btn]')?.getAttribute('data-form-modified') })
            setDraftStore(prev => {
              const next = { ...prev, [tab.pageName]: vals }
              try { sessionStorage.setItem('css_draft_store', JSON.stringify(next)) } catch {}
              return next
            })
          }
          setUnsavedGuard(null)
          doCloseTab(id)
        },
        onCancel: () => setUnsavedGuard(null),
      })
      return
    }
    doCloseTab(id)
  }, [svc, activeTabId, doCloseTab])

  // ── Tab shortcuts ─────────────────────────────────────────────────────────
  // Alt+→ / Alt+←           next / previous open tab, wrapping round the ends
  // Alt+PageDown / PageUp   the same, for keyboards without easy arrows
  // Alt+1 … Alt+9           jump straight to that tab · Alt+0 the last one
  // Alt+X                   close the active tab
  //
  // Alt keeps these clear of anything typed into a field, and the capture-phase
  // listener with preventDefault stops the browser taking Alt+← as Back. Close
  // goes through handleCloseTab, so a form with unsaved changes still asks
  // before it goes. Ctrl+W is left alone — the browser closes its own tab on
  // that one and a page cannot stop it.
  useEffect(() => {
    if (!tabs.length) return
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return
      const k = e.key
      const stop = () => { e.preventDefault(); e.stopPropagation() }

      if (k === 'x' || k === 'X' || e.code === 'KeyX') {
        if (!activeTabId) return
        stop()
        handleCloseTab(activeTabId)
        return
      }

      // nothing to move between with a single tab
      if (tabs.length < 2) return
      const at = tabs.findIndex(t => t.id === activeTabId)
      const go = (idx: number) => {
        stop()
        const t = tabs[(idx + tabs.length) % tabs.length]
        if (t) setActiveTabId(t.id)
      }
      // with nothing active (a guard — it normally is), → starts at the first
      // tab and ← at the last, rather than landing somewhere arbitrary
      if (k === 'ArrowRight' || k === 'PageDown') return go(at < 0 ? 0 : at + 1)
      if (k === 'ArrowLeft'  || k === 'PageUp')   return go(at < 0 ? tabs.length - 1 : at - 1)
      // Alt+1..9 pick that tab, Alt+0 the last — a count past the end does nothing
      if (/^[0-9]$/.test(k)) {
        const n = Number(k)
        const idx = n === 0 ? tabs.length - 1 : n - 1
        if (idx < tabs.length) return go(idx)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [tabs, activeTabId, handleCloseTab])

  const handleSelectTab = useCallback((id: string) => {
    setActiveTabId(id)
    // Update active page on server when switching tabs
    if (svc.appName) {
      setTabs(prev => {
        const tab = prev.find(t => t.id === id)
        if (tab) {
          const caption = tab.caption || tab.pageName || null
          apiInstance.post(`/api/app-users/${svc.appName}/activepage`, { page: caption }).catch(() => {})
        }
        return prev
      })
    }
  }, [svc, tabs])

  const handleLogout = useCallback(async () => {
    try { if (app) await logoutApp(app) } catch { /* ignore — never block logout */ }
    const lastApp = sessionStorage.getItem('css-app-appname') || app
    svc.logout(); logout(); window.location.href = lastApp ? `/app/${lastApp}` : '/app/login'
  }, [svc, logout, navigate, app])

  // ── Browser close / refresh → logout via sendBeacon ──────────────────────────
  useEffect(() => {
    if (!app || !token) return
    const handleUnload = () => {
      const url = `/api/app-users/${app}/logout?_t=${encodeURIComponent(token)}`
      navigator.sendBeacon(url, new Blob([JSON.stringify({})], { type: 'application/json' }))
    }
    window.addEventListener('beforeunload', handleUnload)
    return () => window.removeEventListener('beforeunload', handleUnload)
  }, [app, token])

  // ── Idle Session — auto-logout after inactivity (Settings → Others) ─────────
  useEffect(() => {
    const others: any = (svc.appProperties as any)?.others
    if (!others?.idleSession) return
    const timeoutMin = Number(others.idleTimeout) || 0
    if (timeoutMin <= 0) return
    const notifyMin = Math.max(0, Number(others.idleTimeoutNotify) || 0)

    let warnTimer: ReturnType<typeof setTimeout>
    let logoutTimer: ReturnType<typeof setTimeout>
    let countdownInt: ReturnType<typeof setInterval> | undefined
    const WARN_TOAST_ID = 'idle-warn'
    const warnStyle = { background: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d' }

    const showWarn = (secondsLeft: number) => {
      const m = Math.floor(secondsLeft / 60)
      const s = secondsLeft % 60
      const clock = `${m}:${String(s).padStart(2, '0')}`
      toast(`Logging out in ${clock} due to inactivity`, {
        id: WARN_TOAST_ID, duration: Infinity, icon: '⏰', position: 'top-center', style: warnStyle,
      })
    }

    const reset = () => {
      clearTimeout(warnTimer)
      clearTimeout(logoutTimer)
      if (countdownInt) { clearInterval(countdownInt); countdownInt = undefined }
      // Any activity dismisses a showing inactivity warning — the clock restarts.
      toast.dismiss(WARN_TOAST_ID)
      const ms     = timeoutMin * 60_000
      const warnAt = ms - notifyMin * 60_000
      if (notifyMin > 0 && warnAt > 0 && warnAt < ms) {
        warnTimer = setTimeout(() => {
          let secs = notifyMin * 60
          showWarn(secs)                      // initial render
          countdownInt = setInterval(() => {  // live tick-down
            secs -= 1
            if (secs <= 0) { clearInterval(countdownInt!); countdownInt = undefined; return }
            showWarn(secs)
          }, 1000)
        }, warnAt)
      }
      logoutTimer = setTimeout(() => {
        if (countdownInt) { clearInterval(countdownInt); countdownInt = undefined }
        toast.dismiss(WARN_TOAST_ID)
        toast.error('Session timed out due to inactivity', { position: 'top-center' })
        handleLogout()
      }, ms)
    }

    const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click']
    events.forEach(e => window.addEventListener(e, reset, { passive: true }))
    reset()  // start the clock
    return () => {
      clearTimeout(warnTimer)
      clearTimeout(logoutTimer)
      if (countdownInt) clearInterval(countdownInt)
      toast.dismiss(WARN_TOAST_ID)
      events.forEach(e => window.removeEventListener(e, reset))
    }
  }, [svc, handleLogout])

  // ── Login Control — auto-logout at Login End Time ──────────────────────────
  // Shows a "3 minutes" message first, then a live countdown timer in the last minute.
  useEffect(() => {
    const others: any = (svc.appProperties as any)?.others
    if (!others?.loginControl || !others.loginEndTime) return
    const [eh, em] = String(others.loginEndTime).split(':').map(Number)
    if (isNaN(eh)) return

    const WARN_MS  = 3 * 60_000   // 3-minute message
    const TIMER_MS = 1 * 60_000   // last 1 minute → live countdown
    const WARN_ID = 'login-end-warn'
    const warnStyle = { background: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d' }
    let msgTimer: ReturnType<typeof setTimeout>
    let timerStart: ReturnType<typeof setTimeout>
    let logoutTimer: ReturnType<typeof setTimeout>
    let countdownInt: ReturnType<typeof setInterval> | undefined

    const now = new Date()
    const end = new Date(now)
    end.setHours(eh, em || 0, 0, 0)
    const msToEnd = end.getTime() - now.getTime()

    if (msToEnd <= 0) {
      // Already at/after Login End Time → log out immediately
      toast.error('Login session time is over', { position: 'top-center' })
      handleLogout()
      return
    }

    const showMsg = () =>
      toast('Your login session will end in 3 minutes', { id: WARN_ID, duration: Infinity, icon: '⏰', position: 'top-center', style: warnStyle })

    // Live countdown (mm:ss) for the final minute
    const startCountdown = (secondsLeft: number) => {
      const render = (secs: number) => {
        const m = Math.floor(secs / 60), s = secs % 60
        toast(`Login session ends in ${m}:${String(s).padStart(2, '0')}`, {
          id: WARN_ID, duration: Infinity, icon: '⏰', position: 'top-center', style: warnStyle,
        })
      }
      let secs = secondsLeft
      render(secs)
      countdownInt = setInterval(() => {
        secs -= 1
        if (secs <= 0) { clearInterval(countdownInt!); countdownInt = undefined; return }
        render(secs)
      }, 1000)
    }

    // Stage 1 — 3-minute message
    const msToMsg = msToEnd - WARN_MS
    if (msToMsg > 0) {
      msgTimer = setTimeout(showMsg, msToMsg)
    } else if (msToEnd > TIMER_MS) {
      showMsg()   // already inside the 3-min window (but >1 min left) → show now
    }

    // Stage 2 — live countdown for the final minute
    const msToTimer = msToEnd - TIMER_MS
    if (msToTimer > 0) {
      timerStart = setTimeout(() => startCountdown(60), msToTimer)
    } else {
      startCountdown(Math.max(1, Math.ceil(msToEnd / 1000)))  // already in the last minute
    }

    logoutTimer = setTimeout(() => {
      if (countdownInt) clearInterval(countdownInt)
      toast.dismiss(WARN_ID)
      toast.error('Login session time is over', { position: 'top-center' })
      handleLogout()
    }, msToEnd)

    return () => {
      clearTimeout(msgTimer)
      clearTimeout(timerStart)
      clearTimeout(logoutTimer)
      if (countdownInt) clearInterval(countdownInt)
      toast.dismiss(WARN_ID)
    }
  }, [svc, handleLogout])

  // ── Password Reset Days — force a password change when expired ──────────────
  useEffect(() => {
    const others: any = (svc.appProperties as any)?.others
    const days = Number(others?.passwordResetDays) || 0
    if (days <= 0) return
    const changed = (svc.variables as any)?.pwdchgdt
    if (!changed) return
    const changedDate = new Date(changed)
    if (isNaN(changedDate.getTime())) return
    const elapsed = Math.floor((Date.now() - changedDate.getTime()) / 86_400_000)
    if (elapsed >= days) {
      toast.error('Your password has expired. Please set a new password.', { position: 'top-center' })
      setPwdForced(true)
      setChangePwdOpen(true)
    }
  }, [svc])

  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = localStorage.getItem('css_sidebar_width')
    return saved ? Number(saved) : 260
  })
  // Menu Side (user menu → Appearance): which edge the sidebar sits on.
  // Per browser, like the sidebar width — a personal layout choice, not an app setting.
  const [menuSide, setMenuSide] = useState<'left' | 'right' | 'top'>(() => {
    const v = localStorage.getItem('css_menu_side')
    return v === 'right' || v === 'top' ? v : 'left'
  })
  const changeMenuSide = (side: 'left' | 'right' | 'top') => {
    setMenuSide(side)
    try { localStorage.setItem('css_menu_side', side) } catch {}
  }
  // A row of menus across the page only works with room to spare; a phone keeps
  // the drawer it always had.
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 900)
  useEffect(() => {
    const h = () => setNarrow(window.innerWidth <= 900)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  const menuTop = menuSide === 'top' && !narrow
  // the chat sits opposite the menu; with a top bar there is no side to avoid
  const chatSide: 'left' | 'right' = menuSide === 'right' ? 'left' : 'right'
  const isResizing = useRef(false)

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault()
    isResizing.current = true
    const startX = e.clientX
    const startW = sidebarWidth
    const onMove = (ev: MouseEvent) => {
      if (!isResizing.current) return
      // on the right-hand side the grip is on the sidebar's LEFT edge, so
      // dragging left has to widen it
      const delta = menuSide === 'right' ? startX - ev.clientX : ev.clientX - startX
      const newW = Math.min(400, Math.max(160, startW + delta))
      setSidebarWidth(newW)
    }
    const onUp = () => {
      isResizing.current = false
      setSidebarWidth(w => { localStorage.setItem('css_sidebar_width', String(w)); return w })
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }
  // const activeTab = tabs.find(t => t.id === activeTabId) ?? null

  return (
    <div style={{
      height: '100dvh', display: 'flex', flexDirection: 'column',
      fontFamily: 'Outfit, sans-serif', overflow: 'hidden', background: '#f3f4f6'
    }}>
      {/* Dynamic styles for customTheme */}
      {customTheme && (
        <style>{`
          #css-topbar-search { color: #fff !important; caret-color: #fff !important; }
          #css-topbar-search::placeholder { color: rgba(255,255,255,.80) !important; }
        `}</style>
      )}

      {/* ══ Topbar ══════════════════════════════════════════════════════════ */}
      <div className="css-topbar" style={{
        height: customTheme ? 56 : 50, flexShrink: 0, display: 'flex', alignItems: 'center',
        position: 'sticky', top: 0, zIndex: 100,
        background: customTheme
          ? `linear-gradient(135deg, ${primary}f0 0%, ${primary}d0 40%, ${primary}b8 70%, ${primary}e8 100%)`
          : primary,
        backdropFilter: customTheme ? 'blur(12px) saturate(1.6)' : undefined,
        WebkitBackdropFilter: customTheme ? 'blur(12px) saturate(1.6)' : undefined,
        boxShadow: customTheme
          ? `0 4px 24px rgba(0,0,0,.22), 0 1px 0 rgba(255,255,255,.22) inset, 0 -1px 0 rgba(0,0,0,.10) inset`
          : '0 2px 8px rgba(0,0,0,.18)',
        borderBottom: customTheme ? '1px solid rgba(255,255,255,.15)' : undefined,
      }}>

        {/* Glass overlays — clipped to topbar bounds */}
        {customTheme && (
          <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
            {/* Glass shine overlay — top highlight */}
            <div style={{
              position: 'absolute', top: 0, left: 0, right: 0, height: '55%',
              background: 'linear-gradient(to bottom, rgba(255,255,255,.18) 0%, rgba(255,255,255,.04) 100%)',
              borderRadius: '0 0 60% 60% / 0 0 30px 30px',
            }} />
            {/* Glass shimmer — diagonal light streak */}
            <div style={{
              position: 'absolute', top: '-20px', left: '30%', width: '180px', height: '140px',
              background: 'linear-gradient(115deg, rgba(255,255,255,.15) 0%, rgba(255,255,255,0) 60%)',
              transform: 'skewX(-20deg)',
            }} />
          </div>
        )}
        {/* Bottom frosted border glow */}
        {customTheme && (
          <div style={{
            position: 'absolute', bottom: 0, left: 0, right: 0, height: 1,
            background: 'linear-gradient(90deg, rgba(255,255,255,0) 0%, rgba(255,255,255,.40) 30%, rgba(255,255,255,.40) 70%, rgba(255,255,255,0) 100%)',
            pointerEvents: 'none',
          }} />
        )}

        {/* Logo + App name */}
        <div className="css-app-logo" style={{ display: 'flex', alignItems: 'center', height: '100%', flexShrink: 0 }}>
          <div style={{
            width: customTheme ? 60 : 54, height: '100%', display: 'flex', alignItems: 'center',
            justifyContent: 'center', padding: '0 10px',
            borderRight: customTheme ? '1px solid rgba(255,255,255,.18)' : '1px solid rgba(255,255,255,.2)',
            background: customTheme ? 'rgba(255,255,255,.12)' : undefined,
          }}>
            <div style={{
              background: customTheme ? 'rgba(255,255,255,.95)' : '#fff',
              borderRadius: customTheme ? 10 : 8, width: 36, height: 36,
              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
              boxShadow: customTheme ? '0 2px 8px rgba(0,0,0,.18)' : undefined,
            }}>
              <CSSLogo size={28} />
            </div>
          </div>
          {/* NexGen brand (white on the theme-coloured bar); the application name is shown on the right */}
          <span className="css-app-name" title={app ? `NexGen · ${app}` : 'NexGen'} style={{
            color: '#fff', padding: '0 14px', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', height: '100%'
          }}>
            {/* optical centring: the g's tail hangs below the line, so lift the mark a little */}
            <span style={{ display: 'inline-flex', transform: 'translateY(-3.5px)' }}><NexGenWord color="#fff" size={21} /></span>
          </span>
        </div>

        {/* Divider + Hamburger — nothing to open when the menu is a top bar */}
        {!menuTop && <>
        <div className="css-topbar-divider" style={{ width: 1, height: 28, background: 'rgba(255,255,255,.3)', flexShrink: 0 }} />
        <button onClick={() => setSidebarOpen(o => !o)}
          style={{
            background: 'none', border: 'none', cursor: 'pointer', color: '#fff',
            padding: '0 14px', height: '100%', display: 'flex', alignItems: 'center',
            justifyContent: 'center', fontSize: 20, flexShrink: 0
          }}>
          ☰
        </button>
        </>}

        {/* Centre title */}
        <span className="css-centre-title" style={{
          color: '#fff', fontSize: 13, fontWeight: 700,
          letterSpacing: '0.08em', textTransform: 'uppercase',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          flex: 1, padding: '0 8px'
        }}>
          {appTitle}
        </span>

        {/* Search — hidden on mobile */}
        <div style={{ position: 'relative', flexShrink: 0, marginRight: 10 }}
          className="css-search-wrap">
          <input
            id="css-topbar-search"
            value={searchText}
            placeholder="search..."
            onChange={e => {
              const q = e.target.value
              setSearchText(q)
              if (q.trim()) {
                const results = (svc.rawMenu || []).filter((r: any) =>
                  r.visible === 'T' && r.pagetype !== 'head' &&
                  String(r.caption ?? '').toUpperCase().includes(q.toUpperCase())
                )
                setSearchResults(results)
                setSearchHi(0)
                setSearchOpen(true)
              } else {
                setSearchResults([]); setSearchOpen(false)
              }
            }}
            onBlur={() => setTimeout(() => setSearchOpen(false), 180)}
            onKeyDown={e => {
              const n = searchResults.length
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                if (!n) return
                e.preventDefault()
                if (!searchOpen) { setSearchOpen(true); return }
                const next = (searchHi + (e.key === 'ArrowDown' ? 1 : -1) + n) % n
                setSearchHi(next)
                searchListRef.current?.querySelector<HTMLElement>(`[data-si="${next}"]`)?.scrollIntoView({ block: 'nearest' })
              } else if (e.key === 'Enter') {
                const item = searchOpen ? searchResults[searchHi] : undefined
                if (!item) return
                e.preventDefault()
                setSearchText(''); setSearchOpen(false)
                handleSelectMenu(item as MenuItem)
              } else if (e.key === 'Escape') {
                // first Escape closes the list and clears the box; the old text is never useful afterwards
                setSearchOpen(false); setSearchText(''); setSearchResults([])
                ;(e.currentTarget as HTMLInputElement).blur()
              }
            }}
            style={{
              width: customTheme ? 220 : 200, padding: '6px 32px 6px 14px',
              border: customTheme ? '1px solid rgba(0,0,0,.20)' : '1px solid rgba(255,255,255,.3)',
              borderRadius: customTheme ? 20 : 4,
              background: customTheme ? 'rgba(0,0,0,.20)' : 'rgba(255,255,255,.15)',
              color: '#fff', fontSize: 12, outline: 'none', fontFamily: 'Outfit, sans-serif',
              boxShadow: customTheme ? 'inset 0 2px 4px rgba(0,0,0,.15)' : undefined,
            }}
          />
          <span style={{
            position: 'absolute', right: 8, top: '50%',
            transform: 'translateY(-50%)', color: 'rgba(255,255,255,.6)',
            fontSize: 13, pointerEvents: 'none'
          }}>🔍</span>

          {searchOpen && searchResults.length > 0 && (
            <div ref={searchListRef} role="listbox" style={{
              position: 'absolute', top: '110%', right: 0, width: 300,
              background: '#fff', borderRadius: 6, boxShadow: '0 8px 24px rgba(0,0,0,.18)',
              border: '1px solid #e5e7eb', zIndex: 200, maxHeight: 300, overflowY: 'auto'
            }}>
              {searchResults.map((item: any, si: number) => (
                <div key={item.name} data-si={si} role="option" aria-selected={si === searchHi}
                  onMouseDown={() => {
                    setSearchText(''); setSearchOpen(false)
                    handleSelectMenu(item as MenuItem)
                  }}
                  style={{
                    padding: '9px 10px 9px 14px', cursor: 'pointer', fontSize: 13,
                    color: '#374151', borderBottom: '1px solid #f3f4f6',
                    display: 'flex', alignItems: 'center', gap: 8,
                    background: si === searchHi ? (primary + '14') : '#fff',
                    boxShadow: si === searchHi ? `inset 3px 0 0 ${primary}` : 'none',
                  }}
                  onMouseEnter={() => setSearchHi(si)}
                >
                  <span style={{ color: primary + 'bb', flexShrink: 0 }}>
                    <PageIcon pagetype={item.pagetype ?? 'Screen'} />
                  </span>
                  <span style={{ flex: 1 }}>{item.caption}</span>
                  <span style={{ fontSize: 10, color: '#d1d5db', textTransform: 'uppercase', marginRight: 4 }}>
                    {item.pagetype}
                  </span>
                  <span
                    title="Show in menu"
                    onMouseDown={e => {
                      e.stopPropagation()
                      setSearchText(''); setSearchOpen(false)
                      const raw: MenuItem[] = svc.rawMenu || []
                      // Build full ancestor path from item up to root
                      const buildAncestorPath = (startName: string): string[] => {
                        const path: string[] = []
                        let cur: string | null = startName
                        const visited = new Set<string>()
                        while (cur && !visited.has(cur)) {
                          visited.add(cur)
                          const node = raw.find((m: MenuItem) => m.name === cur)
                          if (!node) break
                          if (node.type === 'h') path.unshift(cur)  // only groups (h = header)
                          cur = (node.parent && node.parent !== '') ? node.parent : null
                        }
                        return path
                      }
                      const ancestorPath = buildAncestorPath(item.name)
                      // target = deepest group in path
                      const targetGroup = ancestorPath[ancestorPath.length - 1] ?? item.name
                      setSidebarOpen(true)
                      // Single dispatch — all FlyoutMenuItems receive it:
                      //   items in `path` → expand; others → close
                      //   item matching `name` → flash highlight
                      setTimeout(() => {
                        window.dispatchEvent(new CustomEvent('css:highlightMenu', {
                          detail: { name: targetGroup, path: ancestorPath }
                        }))
                        // scroll to deepest visible element after expand
                        setTimeout(() => {
                          const el = document.querySelector<HTMLElement>(`[data-menuname="${targetGroup}"]`)
                          el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
                        }, 300)
                      }, 150)
                    }}
                    style={{
                      flexShrink: 0, width: 24, height: 24, borderRadius: 4,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      background: si === searchHi ? primary : 'transparent',
                      color: si === searchHi ? '#fff' : '#9ca3af',
                      transition: 'background .15s, color .15s',
                      cursor: 'pointer',
                    }}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M5 12h14M13 6l6 6-6 6"/>
                    </svg>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Chat Button — only when plugin installed AND chat enabled */}

        {chatEnabled && <button onClick={() => { setChatOpen(o => !o); setChatUnread(0) }} title="Chat"
          style={{ background: chatOpen ? 'rgba(255,255,255,.15)' : 'none',
            border:'none', cursor:'pointer', color:'#fff',
            padding:'0 14px', height:'100%',
            display:'flex', alignItems:'center', justifyContent:'center', position:'relative',
            borderLeft:'1px solid rgba(255,255,255,.15)' }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
          </svg>
          {chatUnread > 0 && (
            <span style={{ position:'absolute', top:8, right:6, minWidth:16, height:16,
              borderRadius:8, background:'#ef4444', color:'#fff', padding:'0 4px',
              fontSize:10, fontWeight:700, display:'flex', alignItems:'center', justifyContent:'center' }}>
              {chatUnread > 9 ? '9+' : chatUnread}
            </span>
          )}
        </button>}

        {/* Notification Bell — only when notifications enabled in app settings */}
        {!isQRLogin && (svc.appProperties as any)?.others?.notifications !== false && <div style={{ position: 'relative', height: '100%', display: 'flex', alignItems: 'center' }}>
            <button onClick={() => setNotifOpen(o => !o)} title="Notifications"
              style={{ background: 'none', border: 'none', cursor: 'pointer',
                color: '#fff', padding: '0 14px', height: '100%',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                borderLeft: '1px solid rgba(255,255,255,.15)', position: 'relative' }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>
              </svg>
              {notifCount > 0 && (
                <span style={{ position: 'absolute', top: 8, right: 6, minWidth: 16, height: 16,
                  borderRadius: 8, background: '#ef4444', color: '#fff', padding: '0 4px',
                  fontSize: 10, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {notifCount > 9 ? '9+' : notifCount}
                </span>
              )}
            </button>

            {/* Notification dropdown */}
            {notifOpen && (
              <>
                {/* Backdrop — tap outside to close */}
                <div onClick={() => setNotifOpen(false)}
                  style={{ position: 'fixed', inset: 0, zIndex: 299, background: 'rgba(0,0,0,.2)' }} />
                <div style={{ position: 'fixed', top: 56, right: 0, left: 0,
                  width: '100%', maxWidth: 400, marginLeft: 'auto',
                  background: '#fff', borderRadius: '0 0 12px 12px',
                  boxShadow: '0 12px 40px rgba(0,0,0,.18)', zIndex: 300, overflow: 'hidden',
                  border: '1px solid #e5e7eb' }}>

                {/* Header */}
                <div style={{ padding: '14px 18px 12px', borderBottom: '1px solid #f0f0f0',
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  background: '#fff' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={primary} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>
                    </svg>
                    <span style={{ fontWeight: 700, fontSize: 14, color: '#111' }}>Notifications</span>
                    {notifCount > 0 && (
                      <span style={{ background: primary, color: '#fff', borderRadius: 10,
                        padding: '1px 7px', fontSize: 11, fontWeight: 700 }}>
                        {notifCount}
                      </span>
                    )}
                  </div>
                  <button onClick={() => setNotifOpen(false)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer',
                      color: '#9ca3af', fontSize: 20, lineHeight: 1, padding: '0 2px' }}>×</button>
                </div>
                {notifications.length > 0 && (
                  <div style={{ padding: '6px 12px 2px', display: 'flex', justifyContent: 'flex-end' }}>
                    <button onClick={async () => {
                      // every pending one on the server, not just the capped list shown here
                      if (await svc.markAllNotificationsRead()) { setNotifications([]); setNotifTotal(0) }
                    }} style={{ fontSize: 11, fontWeight: 600, color: primary,
                      background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}>
                      ✓ Mark all as read
                    </button>
                  </div>
                )}

                {/* Body */}
                {notifications.length === 0 ? (
                  <div style={{ padding: '32px 20px', textAlign: 'center' }}>
                    <div style={{ fontSize: 32, marginBottom: 8 }}>🔔</div>
                    <div style={{ color: '#9ca3af', fontSize: 13 }}>No new notifications</div>
                  </div>
                ) : (
                  <div style={{ maxHeight: 420, overflowY: 'auto', padding: '10px 12px',
                    display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {notifications.map((n: any, i: number) => {
                      const typeColor = n.type === 'error' ? '#ef4444'
                        : n.type === 'warning' ? '#f59e0b'
                        : n.type === 'success' ? '#22c55e'
                        : primary
                      const typeBg = n.type === 'error' ? '#fef2f2'
                        : n.type === 'warning' ? '#fffbeb'
                        : n.type === 'success' ? '#f0fdf4'
                        : `${primary}0d`
                      return (
                        <div key={n.id || i} style={{
                          background: '#fff', borderRadius: 10, padding: '12px 14px',
                          border: `1px solid #e5e7eb`,
                          borderLeft: `4px solid ${typeColor}`,
                          boxShadow: '0 1px 4px rgba(0,0,0,.06)',
                        }}>
                          {/* Type badge + title */}
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                            <span style={{ background: typeBg, color: typeColor,
                              fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 4,
                              textTransform: 'uppercase', letterSpacing: '.04em' }}>
                              {n.type || 'info'}
                            </span>
                            {n.priority && n.priority !== 'medium' && (
                              <span style={{ fontSize: 10, color: '#9ca3af' }}>
                                {n.priority === 'high' ? '🔴' : '⚪'} {n.priority}
                              </span>
                            )}
                          </div>
                          <div style={{ fontWeight: 600, fontSize: 13, color: '#111', marginBottom: 4, lineHeight: 1.4 }}>
                            {n.title}
                          </div>
                          <div style={{ fontSize: 12, color: '#6b7280', lineHeight: 1.6 }}>
                            {n.message}
                          </div>
                          {/* Image */}
                          {n.imgpath && (
                            <img src={n.imgpath} alt="" style={{ width: '100%', borderRadius: 6, marginTop: 8, maxHeight: 120, objectFit: 'cover' }} />
                          )}
                          {/* Link / Report / URL */}
                          {(n.linktype || n.url || n.link) && (
                            <button
                              onClick={async () => {
                                setNotifOpen(false)
                                const lt = (n.linktype || '').toLowerCase()
                                if (lt === 'chat') {
                                  setChatOpen(true); setChatUnread(0)
                                  // Mark read
                                  if (await svc.markNotificationRead(n.id || n.notification_id)) dropNotif(n)
                                } else if (lt === 'report') {
                                  const params = n.linkvalue ? { _notifParam: n.linkvalue } : {}
                                  // Force reload even if tab already open
                                  const existing = tabs.find(t => t.pageName === n.link)
                                  if (existing) {
                                    setTabs(prev => prev.map(t =>
                                      t.id === existing.id
                                        ? { ...t, linkParams: params, loadKey: `notif_${Date.now()}` }
                                        : t
                                    ))
                                    setActiveTabId(existing.id)
                                  } else {
                                    openPageTab('report', n.link, params, false, false)
                                  }
                                } else if (lt === 'screen' || lt === 'form' || lt === 'page') {
                                  let params: Record<string,any> = {}
                                  let lcate: string | undefined
                                  if (n.linkvalue) {
                                    try {
                                      const parsed = JSON.parse(n.linkvalue)
                                      if (parsed && typeof parsed === 'object' && parsed.recid) {
                                        params = { _recid: parsed.recid }
                                        lcate  = 'load'
                                      } else if (parsed && typeof parsed === 'object') {
                                        params = parsed
                                        lcate  = 'open'
                                      } else if (parsed !== null && parsed !== '') {
                                        // a bare id ("123") is the record to load
                                        params = { _recid: parsed }
                                        lcate  = 'load'
                                      }
                                    } catch {
                                      params = {}
                                    }
                                  }
                                  if (n.link) openPageTab('screen', n.link, params, false, false, lcate)   // no page name → nothing to open
                                } else if (n.url || n.link) {
                                  window.open(n.url || n.link, '_blank', 'noopener,noreferrer')
                                }
                              }}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 4,
                                marginTop: 8, fontSize: 11, fontWeight: 600,
                                color: typeColor, background: typeBg,
                                border: `1px solid ${typeColor}40`, borderRadius: 5,
                                padding: '3px 10px', cursor: 'pointer' }}>
                              {(n.linktype || '').toLowerCase() === 'report' ? '📊' :
                               (n.linktype || '').toLowerCase() === 'screen' ? '📋' :
                               (n.linktype || '').toLowerCase() === 'chat'   ? '💬' : '🔗'}
                              &nbsp;{n.linktype || 'View'}
                            </button>
                          )}
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
                            {n.created_date ? (
                              <div style={{ fontSize: 11, color: '#d1d5db' }}>
                                {new Date(n.created_date).toLocaleString()}
                              </div>
                            ) : <div />}
                            <button
                              onClick={async () => {
                                if (await svc.markNotificationRead(n.id || n.notification_id)) dropNotif(n)
                              }}
                              style={{ fontSize: 11, fontWeight: 600, color: typeColor,
                                background: typeBg, border: `1px solid ${typeColor}40`,
                                borderRadius: 5, padding: '3px 10px', cursor: 'pointer' }}>
                              ✓ Mark Read
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
              </>
            )}
          </div>}

        {/* AI Agent button — shown only when aiAgent:true in app security settings AND user has Build Access */}
        {(svc.appProperties as any)?.others?.aiAgent === true && (user as any)?.build === 'T' && (
        <button
          onClick={() => {
            const existing = tabs.find(t => t.pageName === '__ai_agent__')
            if (existing) { setActiveTabId(existing.id); return }
            const tabId = `tab_${Date.now()}`
            setTabs(prev => [...prev, {
              id: tabId, pageName: '__ai_agent__', caption: '🤖 AI Agent',
              pagetype: 'Screen', page: { _aiAgent: true }, loading: false,
            }])
            setActiveTabId(tabId)
          }}
          title="AI Agent — Generate Forms & Reports"
          style={{
            background: 'none', border: 'none', cursor: 'pointer',
            color: '#fff', padding: '0 14px', height: '100%',
            display: 'flex', alignItems: 'center', gap: 6,
            fontSize: 13, fontWeight: 600, fontFamily: 'inherit',
            borderLeft: '1px solid rgba(255,255,255,.15)',
            transition: 'background .15s', flexShrink: 0,
          }}
          onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,.1)'}
          onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
        >
          🤖 <span style={{ fontSize: 12 }}>AI Agent</span>
        </button>
        )}

        {/* Avatar + username */}
        <div ref={avatarRef} style={{
          display: 'flex', alignItems: 'center', gap: 6,
          padding: '0 14px', height: '100%', flexShrink: 0,
          borderLeft: '1px solid rgba(255,255,255,.15)', cursor: 'pointer',
          background: userMenuOpen ? 'rgba(255,255,255,.1)' : 'transparent',
          transition: 'background .15s',
        }}
          onClick={() => setUserMenuOpen(o => !o)} title="Account"
          onMouseEnter={e => { if (!userMenuOpen) e.currentTarget.style.background = 'rgba(255,255,255,.1)' }}
          onMouseLeave={e => { if (!userMenuOpen) e.currentTarget.style.background = 'transparent' }}
        >
          <div style={{
            width: customTheme ? 32 : 28, height: customTheme ? 32 : 28, borderRadius: '50%',
            background: customTheme ? 'rgba(255,255,255,.25)' : 'rgba(255,255,255,.3)',
            border: customTheme ? '2px solid rgba(255,255,255,.6)' : '2px solid rgba(255,255,255,.5)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: customTheme ? 13 : 12, fontWeight: 700, color: '#fff', flexShrink: 0,
            boxShadow: customTheme ? '0 2px 8px rgba(0,0,0,.2), inset 0 1px 0 rgba(255,255,255,.3)' : undefined,
            backdropFilter: customTheme ? 'blur(4px)' : undefined,
          }}>
            {(user?.username?.[0] || '?').toUpperCase()}
          </div>
          {!isMobile && (
            <span style={{ fontSize: 12, color: '#fff', fontWeight: 500 }}>
              {user?.username}
            </span>
          )}
        </div>
      </div>

      {/* ══ Top menu bar — Menu Side = Top, on a wide enough window ═════════ */}
      {menuTop && (
        <div style={{
          display: 'flex', alignItems: 'stretch', flexShrink: 0,
          background: customTheme ? '#f8fafc' : '#fff',
          borderBottom: customTheme ? '1px solid #e2e8f0' : '1px solid #e5e7eb',
          boxShadow: customTheme ? '0 2px 12px rgba(0,0,0,.07)' : '0 2px 8px rgba(0,0,0,.05)',
          overflowX: 'auto', overflowY: 'hidden',
        }}>
          <FavContext.Provider value={{ favs, toggleFav }}>
            {menuLoading
              ? <div style={{ padding: '9px 16px', fontSize: 13, color: '#9ca3af' }}>Loading menu…</div>
              : <MenuRoot menu={menu} activePageName={activePageName}
                  onSelect={handleSelectMenu} primary={primary} horizontal customTheme={customTheme} />}
            {/* Favourites live in the sidebar's own block, so in this layout they
                ride along at the end of the bar rather than disappearing. */}
            {favItems.length > 0 && <div style={{ width: 1, background: '#e5e7eb', margin: '6px 4px', flexShrink: 0 }} />}
            {favItems.map(it => (
              <div key={`favtop-${favKey(it)}`} onClick={() => handleSelectMenu(it)}
                title={it.caption || it.name}
                style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '9px 12px', cursor: 'pointer',
                  fontSize: 13, color: '#374151', whiteSpace: 'nowrap', flexShrink: 0,
                  borderBottom: '3px solid transparent' }}
                onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f3f4f6'}
                onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}>
                <StarIcon filled color={primary} />
                {it.caption || it.name}
              </div>
            ))}
          </FavContext.Provider>
        </div>
      )}

      {/* ══ Body ════════════════════════════════════════════════════════════ */}
      <div style={{ flex: 1, display: 'flex', flexDirection: menuSide === 'right' ? 'row-reverse' : 'row',
        overflow: 'hidden', position: 'relative' }}>

        {/* Mobile backdrop — closes sidebar when tapping outside */}
        {sidebarOpen && (
          <div
            className="css-mobile-backdrop"
            onClick={() => setSidebarOpen(false)}
            style={{
              display: 'none', // shown via CSS on mobile
              position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)',
              zIndex: 49,
            }}
          />
        )}

        {/* ── Collapsed rail (desktop): the top-level icons stay one click away ── */}
        {!menuTop && !sidebarOpen && !isMobile && menu.length > 0 && (
          <div className="css-menu-rail" style={{
            width: 52, flexShrink: 0, overflowY: 'auto', overflowX: 'hidden',
            background: customTheme ? '#f8fafc' : '#fff',
            borderRight: menuSide === 'right' ? 'none' : '1px solid #eef0f3',
            borderLeft: menuSide === 'right' ? '1px solid #eef0f3' : 'none',
            display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '6px 0', gap: 2,
          }}>
            {menu.map(it => {
              const group = (it.children?.length ?? 0) > 0
              const active = !group && (it.pagecat === activePageName || it.name === activePageName)
              return (
                <button key={it.name} type="button" title={it.caption || it.name}
                  onClick={() => group ? setSidebarOpen(true) : handleSelectMenu(it)}
                  style={{
                    width: 40, height: 36, border: 'none', borderRadius: 8, cursor: 'pointer', flexShrink: 0,
                    background: active ? primary + '18' : 'transparent', color: primary,
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  }}
                  onMouseEnter={e => { if (!active) e.currentTarget.style.background = '#f3f4f6' }}
                  onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent' }}>
                  {group || it.icon
                    ? <FolderIcon icon={it.icon} size={15} color={primary} />
                    : <span style={{ color: primary }}><PageIcon pagetype={it.pagetype} /></span>}
                </button>
              )
            })}
          </div>
        )}

        {/* ── Sidebar ── */}
        {!menuTop && (
        <div className={`css-sidebar${sidebarOpen ? '' : ' css-sidebar-closed'}${menuSide === 'right' ? ' css-sidebar-right' : ''}`} style={{
          width: sidebarOpen ? sidebarWidth : 0, flexShrink: 0,
          overflow: 'hidden',
          background: customTheme ? '#f8fafc' : '#fff',
          borderRight: customTheme ? '1px solid #e2e8f0' : 'none',
          display: 'flex', flexDirection: 'column', transition: isResizing.current ? 'none' : 'width .2s ease',
          // the shadow falls away from the menu, so it flips with it
          boxShadow: sidebarOpen
            ? customTheme
              ? `${menuSide === 'right' ? '-3px' : '3px'} 0 16px rgba(0,0,0,.08)`
              : `${menuSide === 'right' ? '-2px' : '2px'} 0 8px rgba(0,0,0,.06)`
            : 'none',
          position: 'relative'
        }}>
          <div style={{
            width: sidebarWidth, flex: 1, display: 'flex',
            flexDirection: 'column', overflow: 'hidden'
          }}>

            {/* Menu */}
            <div style={{ flex: 1, overflowY: 'auto', padding: customTheme ? '8px 0' : '6px 0' }}>
              <FavContext.Provider value={{ favs, toggleFav }}>
              {menuLoading ? (
                <div style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  gap: 8, padding: '24px 16px', color: '#9ca3af', fontSize: 13
                }}>
                  <div style={{
                    width: 16, height: 16, border: '2px solid #e5e7eb',
                    borderTopColor: primary, borderRadius: '50%',
                    animation: 'csspin .7s linear infinite'
                  }} />
                  Loading menu...
                </div>
              ) : menu.length === 0 ? (
                <div style={{ padding: '16px 18px', fontSize: 12, color: '#9ca3af', fontStyle: 'italic' }}>
                  No pages available
                </div>
              ) : (
                <>
                  {favItems.length > 0 && (
                    <div style={{ marginBottom: 4, paddingBottom: 6, borderBottom: '1px solid #f0f0f0' }}>
                      <div onClick={toggleFavsOpen}
                        style={{ padding: '6px 16px 4px', fontSize: 10, fontWeight: 700, letterSpacing: '.06em', color: '#9ca3af', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', userSelect: 'none' }}
                        title={favsOpen ? 'Collapse' : 'Expand'}>
                        <span style={{ transition: 'transform .15s', transform: favsOpen ? 'rotate(90deg)' : 'rotate(0)', display: 'inline-flex', alignItems: 'center' }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
        </span>
                        <StarIcon filled color={primary} /> Favourites
                        <span style={{ marginLeft: 'auto', fontWeight: 600 }}>{favItems.length}</span>
                      </div>
                      {favsOpen && favItems.map(it => (
                        <div key={`fav-${favKey(it)}`}
                          onClick={() => { handleSelectMenu(it); if (window.innerWidth <= 900) setSidebarOpen(false) }}
                          style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 16px', cursor: 'pointer', fontSize: 13, color: '#374151' }}
                          onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f3f4f6'}
                          onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}>
                          <span style={{ color: primary + 'bb', flexShrink: 0 }}><PageIcon pagetype={it.pagetype} /></span>
                          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.caption || it.name}</span>
                          <span role="button" title="Remove from favourites"
                            onClick={e => { e.stopPropagation(); toggleFav(favKey(it)) }}
                            style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', cursor: 'pointer', padding: '0 2px' }}>
                            <StarIcon filled color={primary} />
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <MenuRoot menu={menu} activePageName={activePageName}
                    onSelect={it => {
                      handleSelectMenu(it)
                      if (window.innerWidth <= 900) setSidebarOpen(false)
                    }}
                    primary={primary} customTheme={customTheme} />
                </>
              )}
              </FavContext.Provider>
            </div>

            {/* Privacy Notice Panel */}
            <PrivacyNoticePanel
              open={privacyOpen}
              onClose={() => setPrivacyOpen(false)}
              primary={primary}
            />

            {/* Sidebar footer */}
            <div style={{
              padding: '8px 14px', borderTop: '1px solid #f0f0f0',
              fontSize: 12, color: '#6b7280',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
            }}>
              <button onClick={() => setPrivacyOpen(true)}
                style={{ background: 'none', border: 'none', cursor: 'pointer',
                  fontSize: 12, color: '#6b7280', padding: 0, textDecoration: 'underline' }}
                title="Privacy Notice — DPDP Act 2023">
                🔏 Privacy
              </button>
              <span style={{ color: secondary, flex: 1, textAlign: 'right', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                Champion Soft Solutions
              </span>
              {/* Change app parameters — only visible when the app actually has any */}
              {(svc.appProperties?.parameters ?? []).length > 0 && (
                <button
                  type="button"
                  onClick={() => setParamConfirm(true)}
                  title="Change application parameters"
                  style={{
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    width: 24, height: 24, padding: 0, marginLeft: 4,
                    border: '1px solid transparent', borderRadius: 5,
                    background: 'transparent', color: '#6b7280',
                    cursor: 'pointer', flexShrink: 0,
                  }}
                  onMouseEnter={e => {
                    e.currentTarget.style.background = '#f3f4f6'
                    e.currentTarget.style.color = primary
                    e.currentTarget.style.borderColor = '#e5e7eb'
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.background = 'transparent'
                    e.currentTarget.style.color = '#6b7280'
                    e.currentTarget.style.borderColor = 'transparent'
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
                    stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                  </svg>
                </button>
              )}
            </div>
          </div>
          {/* Resize handle */}
          {sidebarOpen && (
            <div onMouseDown={startResize} style={{
              position:'absolute', top:0, ...(menuSide === 'right' ? { left: 0 } : { right: 0 }),
              width:4, height:'100%',
              cursor:'col-resize', zIndex:10,
              background:'transparent',
            }}
            onMouseEnter={(e:any)=>e.currentTarget.style.background='#e5e7eb'}
            onMouseLeave={(e:any)=>e.currentTarget.style.background='transparent'}
            />
          )}
        </div>
        )}

        {/* ── Content: tab bar + active tab ── */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'auto', WebkitOverflowScrolling: 'touch' } as React.CSSProperties}>

          {locked ? (
            <SessionClosedScreen />
          ) : (
          <>
          {/* Tab bar */}
          <TabBar
            tabs={tabs}
            activeId={activeTabId}
            onSelect={handleSelectTab}
            onClose={handleCloseTab}
            primary={primary}
          />

          {/* Tab content — render ALL tabs, show only active (preserves state) */}
          <div style={{ flex: 1, overflow: 'hidden', position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0, height: 0 }}>
            {/* Home: no tab open, or none active (module tab → Back to Home; the other tabs stay
                open, hidden, and come back from the tab bar) */}
            {!tabs.some(t => t.id === activeTabId) && (
              <HomeDashboard
                username={user?.username || ''} appTitle={appTitle}
                menu={menu} leaves={menuLeaves} mostUsedItems={mostUsedItems} usage={usage} recentItems={recentItems}
                notifications={notifications} notifTotal={notifTotal} primary={primary}
                showNotifications={!isQRLogin && (svc.appProperties as any)?.others?.notifications !== false}
                onOpen={handleSelectMenu}
                onOpenMenu={(groupName?: string) => {
                  setSidebarOpen(true)
                  // Module card → open that group in the menu (same event the menu search uses:
                  // expands an accordion group / opens a flyout group and highlights it)
                  if (groupName) setTimeout(() => window.dispatchEvent(
                    new CustomEvent('css:highlightMenu', { detail: { name: groupName, path: [groupName] } })), 150)
                }}
                onOpenNotifications={() => setNotifOpen(true)}
                chatUnread={chatUnread}
                onOpenChat={chatEnabled ? () => { setChatOpen(true); setChatUnread(0) } : undefined} />
            )}
            {tabs.map(tab => (
              <div key={tab.id} style={{
                position: tab.id === activeTabId ? 'relative' : 'absolute',
                inset: tab.id === activeTabId ? undefined : 0,
                flex: tab.id === activeTabId ? 1 : undefined,
                height: tab.id === activeTabId ? '100%' : undefined,
                display: tab.id === activeTabId ? 'flex' : 'none',
                flexDirection: 'column',
                overflow: 'auto',
                background: '#fff',
                minHeight: 0,
                WebkitOverflowScrolling: 'touch',
              } as React.CSSProperties}>
                <TabContentMemo
                  key={tab.id}
                  tab={tab}
                  onOpenTab={openPageTab}
                  onCaptionChange={caption => setTabs(prev => prev.map(t => t.id === tab.id ? { ...t, caption } : t))}
                />
              </div>
            ))}
          </div>
          </>
          )}

        </div>
      </div>

      {/* ── Parameter Modal ── */}
      <AppParameterModal
        open={paramOpen}
        parameters={parameters}
        autoConfirm={paramAuto}
        onOk={handleParamOk}
        onLogout={handleLogout}
        onCancel={paramCancelable ? () => setParamOpen(false) : undefined}
      />

      {/* ── Built-in calculator (Alt+Shift+C; Alt+C where there is no Windows Calculator) ── */}
      {calcOpen && <Calculator primary={primaryRef.current || '#0d5eaa'} onClose={() => setCalcOpen(false)} />}

      {/* ── Switch Application: pick another application ── */}
      {switchOpen && (
        <div role="dialog" aria-modal="true" aria-label="Switch Application" onClick={() => setSwitchOpen(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 5000, background: 'rgba(15,23,42,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ width: 'min(420px, 100%)', maxHeight: '80vh', display: 'flex', flexDirection: 'column', background: '#fff', borderRadius: 12, boxShadow: '0 24px 60px rgba(0,0,0,.3)', overflow: 'hidden' }}>
            <div style={{ padding: '14px 16px 8px', display: 'flex', alignItems: 'center' }}>
              <div style={{ fontWeight: 700, fontSize: 15, color: '#111827', flex: 1 }}>Switch Application</div>
              <button onClick={() => setSwitchOpen(false)} aria-label="Close" style={{ border: 'none', background: 'none', fontSize: 18, cursor: 'pointer', color: '#6b7280' }}>✕</button>
            </div>
            {switchTarget && switchMfa ? (
              <div className="css-mfa-card" style={{ padding: '4px 16px 16px', ['--bg3' as any]: '#f3f4f6', ['--blue' as any]: primaryRef.current || '#0d5eaa', ['--border' as any]: '#e5e7eb',
                ['--font' as any]: 'inherit', ['--mono' as any]: "'JetBrains Mono', Consolas, monospace", ['--text' as any]: '#111827', ['--text2' as any]: '#4b5563', ['--text3' as any]: '#9ca3af' }}>
                <style>{'.css-mfa-card, .css-mfa-card *{box-sizing:border-box}'}</style>
                <MfaStep challenge={switchMfa} cancelLabel="← Back"
                  onCancel={() => setSwitchMfa(null)}
                  onSuccess={(data: any) => { if (data?.token) void finishSwitch(switchTarget, data); else setSwitchErr('Sign-in failed') }} />
              </div>
            ) : switchTarget ? (
              <form onSubmit={e => { e.preventDefault(); void switchSignIn() }} style={{ padding: '4px 16px 16px', display: 'grid', gap: 10 }}>
                <div style={{ fontSize: 13, color: '#374151' }}>Sign in to <b>{switchTarget}</b> as <b>{switchUser}</b></div>
                <input type="password" autoFocus value={switchPwd} onChange={e => { setSwitchPwd(e.target.value); setSwitchErr(null) }} placeholder="Password" autoComplete="current-password"
                  style={{ width: '100%', boxSizing: 'border-box', padding: '9px 11px', border: `1px solid ${switchErr ? '#ef4444' : '#d1d5db'}`, borderRadius: 8, fontSize: 14 }} />
                {switchErr && <div role="alert" style={{ fontSize: 12.5, color: '#b91c1c' }}>{switchErr}</div>}
                <div style={{ fontSize: 11.5, color: '#6b7280' }}>You stay signed in to <b>{app}</b> until this sign-in succeeds.</div>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button type="button" onClick={() => { setSwitchTarget(null); setSwitchPwd(''); setSwitchErr(null) }} style={{ padding: '7px 14px', border: '1px solid #d1d5db', borderRadius: 8, background: '#fff', cursor: 'pointer' }}>← Back</button>
                  <button type="submit" disabled={!switchPwd || switchBusy} style={{ padding: '7px 16px', border: 'none', borderRadius: 8, background: primaryRef.current || '#0d5eaa', color: '#fff', fontWeight: 600, cursor: switchBusy ? 'wait' : 'pointer', opacity: !switchPwd ? .6 : 1 }}>{switchBusy ? 'Signing in…' : 'Sign in'}</button>
                </div>
              </form>
            ) : (<>
            <div style={{ padding: '0 16px 8px', fontSize: 12, color: '#6b7280' }}>
              Choose an application — you sign in to it here, without leaving <b>{app}</b> until it succeeds.</div>
            {(switchApps?.length ?? 0) > 8 && (
              <div style={{ padding: '0 16px 8px' }}>
                <input autoFocus value={switchQ} onChange={e => setSwitchQ(e.target.value)} placeholder="Search application…"
                  style={{ width: '100%', boxSizing: 'border-box', padding: '7px 10px', border: '1px solid #d1d5db', borderRadius: 7, fontSize: 13 }} />
              </div>
            )}
            <div style={{ overflowY: 'auto', padding: '0 8px 10px' }}>
              {switchApps === null ? <div style={{ padding: 12, fontSize: 13, color: '#6b7280' }}>Loading…</div>
                : switchApps.filter(a => !switchQ.trim() || a.lable.toLowerCase().includes(switchQ.trim().toLowerCase())).map(a => {
                  const current = String(a.lable).toLowerCase() === String(app ?? '').toLowerCase()
                  return (
                    <button key={a.lable} disabled={current} onClick={() => { setSwitchTarget(a.lable); setSwitchPwd(''); setSwitchErr(null) }}
                      style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left', padding: '9px 10px', border: 'none', borderRadius: 8,
                        background: current ? '#f3f4f6' : 'transparent', cursor: current ? 'default' : 'pointer', fontSize: 13.5, color: '#111827' }}
                      onMouseEnter={e => { if (!current) e.currentTarget.style.background = '#eef2ff' }}
                      onMouseLeave={e => { if (!current) e.currentTarget.style.background = 'transparent' }}>
                      <span style={{ width: 28, height: 28, borderRadius: 7, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 12,
                        background: current ? '#e5e7eb' : (primaryRef.current || '#0d5eaa'), color: current ? '#6b7280' : '#fff' }}>{a.lable.slice(0, 2).toUpperCase()}</span>
                      <span style={{ flex: 1 }}>{a.lable}</span>
                      {current && <span style={{ fontSize: 11, color: '#6b7280' }}>current</span>}
                    </button>
                  )
                })}
              {switchApps !== null && switchApps.length === 0 && <div style={{ padding: 12, fontSize: 13, color: '#6b7280' }}>No applications found.</div>}
            </div>
            </>)}
          </div>
        </div>
      )}

      {/* ── Developer Mode: css-dev two-factor step ── */}
      {devMfa && (
        <div role="dialog" aria-modal="true" aria-label="Developer Mode — two-factor authentication"
          style={{ position: 'fixed', inset: 0, zIndex: 5000, background: 'rgba(15,23,42,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <style>{'.css-mfa-card, .css-mfa-card *{box-sizing:border-box}'}</style>
          <div className="css-mfa-card" style={{
            width: 'min(420px, 100%)', maxHeight: '92vh', overflowY: 'auto', background: '#fff', borderRadius: 14, padding: '22px 22px 18px',
            boxShadow: '0 24px 60px rgba(0,0,0,.35)', color: '#111827',
            ['--bg3' as any]: '#f3f4f6', ['--blue' as any]: primaryRef.current || '#0d5eaa', ['--border' as any]: '#e5e7eb',
            ['--font' as any]: 'inherit', ['--mono' as any]: "'JetBrains Mono', Consolas, monospace",
            ['--text' as any]: '#111827', ['--text2' as any]: '#4b5563', ['--text3' as any]: '#9ca3af',
          }}>
            <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 10 }}>Developer Mode (css-dev) — verify to continue</div>
            <MfaStep
              challenge={devMfa}
              allowBackup
              cancelLabel="Cancel"
              onCancel={() => setDevMfa(null)}
              onSuccess={(data: any) => {
                setDevMfa(null)
                if (data?.handoffCode) openDevTab(data)
                else toast.error('Developer Mode could not be started')
              }}
            />
          </div>
        </div>
      )}

      {/* ── User menu (avatar dropdown) ── */}
      <UserMenu
        open={userMenuOpen}
        anchor={avatarRef.current}
        username={user?.username}
        userrole={(user as any)?.userrole}
        version={APP_VERSION_SHORT}
        primary={primary}
        showLogoutSession={(() => {
          const u = String((svc.variables as any)?.usersessionlogin ?? '').trim().toLowerCase()
          return u !== '' && u !== 'no' && svc.sessionStatus?.() === 'Open'
        })()}
        onLogoutSession={() => openPageTab('screen', 'slogou', {}, false, false)}
        onChangePassword={() => setChangePwdOpen(true)}
        onDeveloperMode={String(svc.variables?.build ?? '').toUpperCase() === 'T' ? startDeveloperMode : undefined}
        onSwitchApp={openSwitchApp}
        onLogout={() => setLogoutConfirm(true)}
        onClose={() => setUserMenuOpen(false)}
        menuSide={menuSide}
        onMenuSideChange={changeMenuSide}
          onThemeChange={(color: string, commit?: boolean) => {
            const tKey = app ? `css_theme_${app}` : 'css_theme_primary'
            localStorage.setItem(tKey, color)
            ;(window as any).__cssAppPrimary = color
            primaryRef.current = color
            document.documentElement.style.setProperty('--css-primary', color)
            applyGridHeadVars(color)
            window.dispatchEvent(new StorageEvent('storage', { key: tKey, newValue: color }))
            // Only a settled choice closes the menu. The colour picker reports every
            // move of the cursor, and the hex box every keystroke — closing on those
            // took the picker away while the user was still choosing.
            if (commit) setUserMenuOpen(false)
            setThemeKey(k => k + 1)
          }}
          app={app ?? ''}
          currentTheme={primary}
      />

      {/* ── Logout confirmation ── */}
      <ConfirmDialog
        open={logoutConfirm}
        title="Logout"
        message="Are you sure you want to logout?"
        confirmLabel="Logout"
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={() => { setLogoutConfirm(false); handleLogout() }}
        onCancel={() => setLogoutConfirm(false)}
      />

      {/* ── Change application parameters confirmation ── */}
      <ConfirmDialog
        open={paramConfirm}
        title="Change Application Parameters"
        message="Changing parameters will reset all open forms to a fresh state. Any unsaved changes in open tabs will be lost. Continue?"
        confirmLabel="Continue"
        cancelLabel="Cancel"
        variant="primary"
        onConfirm={() => {
          setParamConfirm(false)
          // Surface the same modal the app shows on first load — but always as a
          // real window (the user explicitly chose to change parameters).
          setParameters(svc.appProperties?.parameters ?? [])
          setParamAuto(false)
          setParamCancelable(true)
          setParamOpen(true)
        }}
        onCancel={() => setParamConfirm(false)}
      />

      {/* ── Change password ── */}
      {/* On successful change we log the user out so they re-authenticate
          with the new password. Standard security pattern — prevents stale
          sessions from continuing under the old credential. */}
      <ChangePasswordDialog
        open={changePwdOpen}
        onClose={() => { if (pwdForced) { handleLogout() } else { setChangePwdOpen(false) } }}
        onSuccess={handleLogout}
        primary={primary}
      />

      {/* ── Popup opened from action scripts: openReport/openScreen(..., {popUp:true}) ── */}
      {scriptPopup && (
        <PopupDialog
          title={scriptPopup.page?.rcaption || scriptPopup.page?.caption || scriptPopup.page?.name || ''}
          onClose={() => setScriptPopup(null)}
          isReport={scriptPopup.ltype === 'report'}
          initialWidth={scriptPopup.popupWidth}
          initialHeight={scriptPopup.popupHeight}>
          {scriptPopup.ltype === 'report'
            ? <ReportViewer
                report={{ ...scriptPopup.page, paramData: (scriptPopup.page?.paramData ?? []).map((p: any) => ({ ...p, paramDefaultValue: scriptPopup.params?.[p.paramName] ?? p.paramDefaultValue })) }}
                feedParams={scriptPopup.params && Object.keys(scriptPopup.params).length ? scriptPopup.params : undefined}
                feedSignal={scriptPopup.params && Object.keys(scriptPopup.params).length ? 1 : undefined}
                autoRun={!!(scriptPopup.params && Object.keys(scriptPopup.params).length)}
              />
            : <FormPreview
                page={scriptPopup.page}
                hideToolbarSave
                openRecId={(scriptPopup.params?._recid ?? scriptPopup.params?.recid) || undefined}
                initialValues={!(scriptPopup.params?._recid ?? scriptPopup.params?.recid) ? scriptPopup.params : undefined}
                onSaveClose={() => setScriptPopup(null)}
              />
          }
        </PopupDialog>
      )}

      <style>{`
        @keyframes csspin { to { transform: rotate(360deg); } }
        ::-webkit-scrollbar { height: 4px; width: 4px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: #d1d5db; border-radius: 2px; }
        @media (max-width: 900px) {
          .css-search-wrap { display: none !important; }
          .css-app-name { display: none !important; }
          .css-centre-title { font-size: 12px !important; }
          .css-sidebar {
            position: fixed !important;
            top: 50px !important;
            left: 0 !important;
            bottom: 0 !important;
            z-index: 50 !important;
            width: 280px !important;
            transition: transform .2s ease !important;
          }
          .css-sidebar-closed {
            transform: translateX(-100%) !important;
            box-shadow: none !important;
          }
          .css-sidebar-right { left: auto !important; right: 0 !important; }
          .css-sidebar-right.css-sidebar-closed { transform: translateX(100%) !important; }
          .css-mobile-backdrop { display: block !important; top: 50px !important; }
        }
        @media (max-width: 480px) {
          .css-app-logo { display: none !important; }
          .css-topbar-divider { display: none !important; }
        }
      `}</style>

      {/* ── Draft Record Confirm Dialog ──────────────────────────────────────── */}
      {draftConfirm && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9999,
          background: 'rgba(0,0,0,0.45)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <div style={{
            background: '#fff', borderRadius: 12, padding: '24px 28px',
            maxWidth: 360, width: '90%',
            boxShadow: '0 24px 64px rgba(0,0,0,0.28)',
            fontFamily: 'Outfit, sans-serif',
          }}>
            <div style={{ fontSize: 22, marginBottom: 8 }}>📋</div>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#111', marginBottom: 6 }}>
              Draft Record Found
            </div>
            <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 20, lineHeight: 1.5 }}>
              A draft was saved for this form.<br />
              Do you want to load the draft record?
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={draftConfirm.onYes} style={{
                flex: 1, padding: '9px 0', borderRadius: 8, border: 'none',
                background: primary, color: '#fff', fontSize: 13,
                fontWeight: 600, cursor: 'pointer',
              }}>
                ✓ Yes, Load Draft
              </button>
              <button onClick={draftConfirm.onNo} style={{
                flex: 1, padding: '9px 0', borderRadius: 8,
                border: '1px solid #e5e7eb',
                background: '#fff', color: '#374151', fontSize: 13,
                fontWeight: 600, cursor: 'pointer',
              }}>
                ✕ No, New Form
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Unsaved Changes Guard Dialog ────────────────────────────────────── */}
      {unsavedGuard && <UnsavedGuardDialog guard={unsavedGuard} primary={primary} />}

      {/* ── Chat Panel — only when plugin installed AND chat enabled ─────────── */}
      {!isQRLogin && chatbotEnabled && <ChatbotPanel open={chatbotOpen} onClose={() => setChatbotOpen(false)} onOpen={() => setChatbotOpen(true)}
        app={app ?? ''} apiInstance={apiInstance} currentUser={user?.username ?? ''} primary={primary}
        appVars={svc.variables as Record<string,any>}
        side={chatSide}
        pages={menuLeaves.filter(m => m.pagecat || MENU_OPENED.has(String(m.pagetype))).map(m => MENU_OPENED.has(String(m.pagetype))
          // dashboard / cView / composite page: opened like its menu item (its config is in the menu item, not a page name)
          ? { page: `menu:${m.name}`, caption: m.caption || m.name, type: 'page' as const }
          : { page: m.pagecat, caption: m.caption || m.pagecat,
              type: (m.pagetype === 'Report' || m.pagetype === 'View') ? 'report' as const : 'screen' as const })}
        onOpenPage={(type, name, params, lcate) => {
          if (type === 'page') { const it = menuLeaves.find(m => `menu:${m.name}` === name); if (it) void handleSelectMenu(it); return }
          // same rule as the menu / default page: only pages the user may open
          const perms = (svc as any).getScreenPerms?.(String(name))
          if (perms && !perms.canView && !perms.canNew) { toast.error(`"${name}" is not in your permissions — ask the administrator.`); return }
          // with report parameters (party, ledger, dates from the chat answer) the report runs with them — an open tab re-runs
          const p = params && Object.keys(params).length ? params : undefined
          // lcate 'new' = the screen ready for a new entry (chatbot "new advance payment"): a tab showing a loaded
          // record starts afresh; a tab with a new entry (maybe half typed) is only brought to the front
          if (lcate === 'new') {
            const ex = tabs.find(t => t.pageName === name)
            // "new advance payment kaveri 25000": values to fill (__prefill) — the screen starts a fresh entry with them,
            // even when its tab is open (a half-typed entry there is replaced: the user asked for this one)
            if (p?.__prefill) {
              if (ex) {
                setTabs(prev => prev.map(t => t.id === ex.id ? { ...t, lcate: 'open', linkParams: p, draft: undefined, loadKey: `${Date.now()}` } : t))
                setActiveTabId(ex.id)
              } else void openPageTab(type, name, p, false, false, 'open')
              return
            }
            if (ex && ex.lcate === 'load') {
              setTabs(prev => prev.map(t => t.id === ex.id ? { ...t, lcate: undefined, linkParams: {}, draft: undefined, loadKey: `${Date.now()}` } : t))
              setActiveTabId(ex.id)
            } else void openPageTab(type, name, {}, false, false, undefined)
            return
          }
          // lcate 'load' = open that record in the screen (chatbot "load APAY/5")
          void openPageTab(type, name, p ?? {}, false, false, lcate ?? (p ? 'open' : undefined))
        }} />}
      {chatEnabled && <ChatPanel open={chatOpen} onClose={() => setChatOpen(false)} primary={primary}
        onRead={() => setChatUnread(0)} onlineUsers={chatOnline}
        side={chatSide} />}


      {/* ── Mobile notification slide-up popup ──────────────────────────────── */}
      {notifPopup && (
        <div style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 9999,
          padding: '0 12px 24px', pointerEvents: 'none' }}>
          <div style={{ background: '#fff', borderRadius: 16, overflow: 'hidden',
            boxShadow: '0 -4px 32px rgba(0,0,0,.2)', pointerEvents: 'all',
            border: '1px solid #e5e7eb',
            borderLeft: `5px solid ${
              notifPopup.type === 'error' ? '#ef4444'
              : notifPopup.type === 'warning' ? '#f59e0b'
              : notifPopup.type === 'success' ? '#22c55e'
              : primary}`,
            animation: 'slideUp .3s ease' }}>
            <style>{`@keyframes slideUp { from { transform:translateY(100%); opacity:0 } to { transform:translateY(0); opacity:1 } }`}</style>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '12px 16px 8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 18 }}>🔔</span>
                <span style={{ fontWeight: 700, fontSize: 14, color: '#111' }}>{notifPopup.title}</span>
              </div>
              <button onClick={() => setNotifPopup(null)}
                style={{ background: 'none', border: 'none', fontSize: 20,
                  color: '#9ca3af', cursor: 'pointer', padding: '0 4px' }}>×</button>
            </div>
            <div style={{ padding: '0 16px 12px', fontSize: 13, color: '#6b7280', lineHeight: 1.6 }}>
              {notifPopup.message}
            </div>
            {notifPopup.imgpath && (
              <img src={notifPopup.imgpath} alt="" style={{ width: '100%', maxHeight: 120, objectFit: 'cover' }} />
            )}
            <div style={{ display: 'flex', gap: 8, padding: '8px 16px 16px' }}>
              {(notifPopup.linktype || notifPopup.url || notifPopup.link) && (
                <button
                  onClick={async () => {
                    setNotifPopup(null)
                    const lt = (notifPopup.linktype || '').toLowerCase()
                    if (lt === 'chat') {
                      setChatOpen(true); setChatUnread(0)
                      await svc.markNotificationRead(notifPopup.id || notifPopup.notification_id)
                      setNotifications(prev => prev.filter(n => (n.id || n.notification_id) !== (notifPopup.id || notifPopup.notification_id)))
                    } else if (lt === 'report') {
                      const params = notifPopup.linkvalue ? { _notifParam: notifPopup.linkvalue } : {}
                      const existing = tabs.find((t: any) => t.pageName === notifPopup.link)
                      if (existing) {
                        setTabs((prev: any) => prev.map((t: any) =>
                          t.id === existing.id ? { ...t, linkParams: params, loadKey: `notif_${Date.now()}` } : t
                        ))
                        setActiveTabId(existing.id)
                      } else {
                        openPageTab('report', notifPopup.link, params, false, false)
                      }
                    } else if (lt === 'screen' || lt === 'form' || lt === 'page') {
                      let params: Record<string,any> = {}; let lcate: string | undefined
                      if (notifPopup.linkvalue) {
                        try {
                          const p = JSON.parse(notifPopup.linkvalue)
                          if (p && typeof p === 'object' && p.recid) { params = { _recid: p.recid }; lcate = 'load' }
                          else if (p && typeof p === 'object') { params = p; lcate = 'open' }
                          else if (p !== null && p !== '') { params = { _recid: p }; lcate = 'load' }
                        } catch { params = {} }
                      }
                      if (notifPopup.link) openPageTab('screen', notifPopup.link, params, false, false, lcate)
                    } else if (notifPopup.url || notifPopup.link) {
                      window.open(notifPopup.url || notifPopup.link, '_blank')
                    }
                  }}
                  style={{ flex: 1, padding: '10px', borderRadius: 8, fontWeight: 600,
                    fontSize: 13, cursor: 'pointer', border: 'none',
                    background: primary, color: '#fff' }}>
                  {(notifPopup.linktype || '').toLowerCase() === 'report' ? '📊' :
                   (notifPopup.linktype || '').toLowerCase() === 'screen' ? '📋' : '🔗'} {notifPopup.linktype || 'View'}
                </button>
              )}
              <button
                onClick={async () => {
                  await svc.markNotificationRead(notifPopup.id || notifPopup.notification_id)
                  setNotifications((prev: any[]) => prev.filter(n => (n.id || n.notification_id) !== (notifPopup.id || notifPopup.notification_id)))
                  setNotifPopup(null)
                }}
                style={{ flex: 1, padding: '10px', borderRadius: 8, fontWeight: 600,
                  fontSize: 13, cursor: 'pointer', background: '#f3f4f6',
                  color: '#374151', border: '1px solid #e5e7eb' }}>
                ✓ Mark Read
              </button>
              <button onClick={() => { setNotifPopup(null); setNotifOpen(true) }}
                style={{ padding: '10px 14px', borderRadius: 8, fontSize: 13,
                  cursor: 'pointer', background: '#f3f4f6',
                  color: '#374151', border: '1px solid #e5e7eb' }}>
                All ({notifications.length})
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}