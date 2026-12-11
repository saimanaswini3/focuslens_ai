import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const localApi = {
  target: 'http://127.0.0.1:8000',
  rewrite: (path) => path.replace(/^\/api/, ''),
  proxyTimeout: 5000,
}

const proxy = {
  '^/api/focus/(?:history|sessions/[0-9a-fA-F-]{36})(?:[?].*)?$': localApi,
  '^/api/analytics/(?:today|daily|range|apps|app)(?:[?].*)?$': localApi,
  '^/api/tasks(?:/[0-9a-fA-F-]{36})?(?:[?].*)?$': localApi,
}

const localServer = { host: '127.0.0.1', strictPort: true, cors: false, proxy }

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { ...localServer, port: 5173 },
  preview: { ...localServer, port: 4173 },
  test: { environment: 'jsdom' },
})
