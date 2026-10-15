// Vite "?raw" imports (file contents as a string) — e.g. import md from './README.md?raw'
declare module '*?raw' {
  const content: string
  export default content
}
