import { defineConfig } from 'vitest/config';

// Sem estes headers o navegador não libera SharedArrayBuffer, e o VFS "opfs" do SQLite não carrega.
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  worker: { format: 'es' },
  build: { target: 'es2023' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  test: { include: ['tests/**/*.test.ts'] },
});
