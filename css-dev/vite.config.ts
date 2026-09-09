import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: '/develop/',
  server: {
    port: 5174,
    host: true,
    proxy: {
      '/api': { target: 'http://localhost:3000', changeOrigin: true },
      '/v3':  { target: 'http://localhost:3000', changeOrigin: true },
       '/data': { target: 'http://localhost:3000', changeOrigin: true },
    }
  },
  build: {
    // ts.worker is 7MB — that's the TypeScript language server, can't be reduced.
    // Silence the warning since these are known-large Monaco workers.
    chunkSizeWarningLimit: 8000,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react':  ['react', 'react-dom', 'react-router-dom'],
          'vendor-monaco': ['monaco-editor', '@monaco-editor/react'],
          'vendor-ui':     ['react-hot-toast', 'zustand'],
        }
      }
    }
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['monaco-editor'],
  },
})