// Product version — injected by Vite from package.json (vite.config.ts → define).
// The V4 build bumps it (tools/release.js, run by PGBuild_EXE_Final.bat); do not hard-code it in components.
declare const __APP_VERSION__: string

export const APP_VERSION: string = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0'
/** what the UI shows — the full build version (4.0.7); every build bumps the last number (tools/release.js) */
export const APP_VERSION_SHORT: string = APP_VERSION
