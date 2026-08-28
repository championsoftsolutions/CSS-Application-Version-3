// CSS side-effect imports
declare module '*.css' {
  const content: Record<string, string>
  export default content
}

// Plain JS files
declare module '*.js'

// Vite env
interface ImportMetaEnv {
  readonly VITE_API_URL?: string
}
interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module 'react-grid-layout/css/styles.css'
declare module 'react-resizable/css/styles.css'
 