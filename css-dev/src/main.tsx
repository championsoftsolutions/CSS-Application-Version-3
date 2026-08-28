import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import './index.css'
import { loader } from '@monaco-editor/react'

// ── Monaco: bundle workers locally so it works offline / on LAN ──────────────
// @monaco-editor/react by default loads from cdn.jsdelivr.net which fails in
// LAN deployments. We import workers directly so Vite bundles them into /develop/.
//
// TS doesn't know about Vite's ?worker suffix — suppress with ts-ignore.
// The imports work correctly at runtime (Vite handles ?worker → Worker class).

// @ts-ignore
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
// @ts-ignore
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'
// @ts-ignore
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'
// @ts-ignore
import * as monaco from 'monaco-editor'

;(self as any).MonacoEnvironment = {
  getWorker(_: unknown, label: string): Worker {
    if (label === 'json')                                  return new (jsonWorker as any)()
    if (label === 'typescript' || label === 'javascript') return new (tsWorker as any)()
    return new (editorWorker as any)()
  },
}

loader.config({ monaco })

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)