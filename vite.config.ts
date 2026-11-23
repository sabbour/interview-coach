import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    testTimeout: 15_000,
  },
  server: {
    watch: {
      ignored: ['**/release/**', '**/build/**', '**/dist/**', '**/.test-*/**'],
    },
  },
  resolve: {
    alias: { '@agent-core': path.join(projectRoot, 'src', 'agent', 'index.ts') },
  },
  plugins: [
    react(),
    {
      name: 'strip-impeccable-live',
      transformIndexHtml(html, context) {
        if (context.server) return html;
        return html.replace(
          /\s*<!-- impeccable-live-start -->[\s\S]*?<!-- impeccable-live-end -->/,
          '',
        );
      },
    },
  ],
});
