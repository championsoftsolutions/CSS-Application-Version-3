import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
    base: '/admin/',
  server: {
    port: 5176,
    proxy: {
      '/api': { target: 'http://localhost:3000', changeOrigin: true },
      '/v3':  { target: 'http://localhost:3000', changeOrigin: true },
    }
  }
})
