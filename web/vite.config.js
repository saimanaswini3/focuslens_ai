import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const proxy = {
  '^/api/analytics/today(?:[?].*)?$': {
    target: 'http://127.0.0.1:8000',
    rewrite: (path) => path.replace(/^\/api/, ''),
    proxyTimeout: 5000,
  },
}

const localServer = { host: '127.0.0.1', strictPort: true, cors: false, proxy }

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { ...localServer, port: 5173 },
  preview: { ...localServer, port: 4173 },
  test: { environment: 'jsdom' },
})
