import { defineConfig } from 'vite';

// В разработке запросы к /api уходят на локальный server.mjs (npm run serve).
export default defineConfig({
  server: { proxy: { '/api': 'http://localhost:8080' } },
});
