/**
 * Menu icons — the SAME names and paths as css-app (Home.tsx MENU_ICON_PATHS / EMOJI_TO_ICON),
 * so an icon picked here shows identically in the css-app menu. Keep the two in sync.
 */
import React from 'react'

export const MENU_ICON_PATHS: Record<string, string> = {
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

export const EMOJI_TO_ICON: Record<string, string> = {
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

/** icon names by category, in picker order */
export const MENU_ICON_GROUPS: { title: string; names: string[] }[] = (() => {
  const g: { title: string; names: string[] }[] = []
  const pairs: [string, string][] = [['Business Core', 'chart-bar'], ['Business Core', 'trending-up'], ['Business Core', 'pie-chart'], ['Business Core', 'activity'], ['Sales & Purchase', 'shopping-cart'], ['Sales & Purchase', 'shopping-bag'], ['Sales & Purchase', 'package'], ['Sales & Purchase', 'tag'], ['Sales & Purchase', 'percent'], ['Finance & Payments', 'rupee'], ['Finance & Payments', 'credit-card'], ['Finance & Payments', 'dollar-sign'], ['Finance & Payments', 'landmark'], ['Finance & Payments', 'receipt'], ['Inventory & Warehouse', 'box'], ['Inventory & Warehouse', 'warehouse'], ['Inventory & Warehouse', 'barcode'], ['Production & Supply Chain', 'factory'], ['Production & Supply Chain', 'truck'], ['Production & Supply Chain', 'ship'], ['Production & Supply Chain', 'scissors'], ['HR & Admin', 'users'], ['HR & Admin', 'user-check'], ['HR & Admin', 'briefcase'], ['HR & Admin', 'award'], ['Documents & Communication', 'file-text'], ['Documents & Communication', 'clipboard'], ['Documents & Communication', 'mail'], ['Documents & Communication', 'message-circle'], ['Documents & Communication', 'printer'], ['System & Settings', 'settings'], ['System & Settings', 'shield'], ['System & Settings', 'key'], ['System & Settings', 'lock'], ['System & Settings', 'tool'], ['System & Settings', 'layers'], ['System & Settings', 'database'], ['System & Settings', 'server'], ['General / Navigation', 'home'], ['General / Navigation', 'globe'], ['General / Navigation', 'calendar'], ['General / Navigation', 'bell'], ['General / Navigation', 'search'], ['General / Navigation', 'map-pin'], ['General / Navigation', 'phone'], ['Garment Industry', 'ruler'], ['Garment Industry', 'layout'], ['Garment Industry', 'git-branch'], ['Garment Industry', 'yarn'], ['Garment Industry', 'fabric'], ['Garment Industry', 'knitting'], ['Garment Industry', 'approval'], ['Asset Management', 'vehicle'], ['Asset Management', 'building'], ['Asset Management', 'computer'], ['Asset Management', 'monitor'], ['Asset Management', 'tool-box'], ['Payroll & HRM', 'user-dollar'], ['Payroll & HRM', 'clock'], ['Payroll & HRM', 'calendar-check'], ['Payroll & HRM', 'user-group'], ['Accounts', 'book-open'], ['Accounts', 'journal'], ['Accounts', 'calculator'], ['Accounts', 'balance'], ['Garment Specific', 'sewing'], ['Garment Specific', 'thread'], ['Garment Specific', 'cut'], ['Garment Specific', 'hanger']]
  for (const [t, n] of pairs) { let x = g.find(y => y.title === t); if (!x) { x = { title: t, names: [] }; g.push(x) } x.names.push(n) }
  return g
})()

/** 'shopping-cart' → 'Shopping Cart' */
export const iconLabel = (name: string) => name.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')

/** named icon → SVG, emoji mapped to its named icon, anything else shown as text */
export function MenuIconView({ icon, size = 16, color = 'currentColor', fallback }: { icon?: string | null; size?: number; color?: string; fallback?: React.ReactNode }) {
  const v = String(icon ?? '').trim()
  const named = v ? (MENU_ICON_PATHS[v] ? v : EMOJI_TO_ICON[v]) : null
  if (named && MENU_ICON_PATHS[named]) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d={MENU_ICON_PATHS[named]} />
      </svg>
    )
  }
  if (v) return <span style={{ fontSize: size, lineHeight: 1, color }}>{v}</span>
  return <>{fallback ?? null}</>
}
