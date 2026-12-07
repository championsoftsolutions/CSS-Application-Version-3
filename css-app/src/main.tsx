import { createRoot } from 'react-dom/client'
import './index.css'
import './apk-notif-client'   // APK WebView notification polling (no-op in browsers)
import App from './App'
import { applyReadonlyBg } from './utils/readonlyBg'

applyReadonlyBg()   // read-only field background chosen in the user menu (Appearance)

// StrictMode removed — it intentionally double-invokes effects in dev,
// causing duplicate SQL fetches that don't exist in production.
createRoot(document.getElementById('root')!).render(
  <App />
)