import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ command }) => ({
  plugins: [react(), {
    name: 'desktop-development-csp',
    transformIndexHtml(html) {
      // React Refresh injects an inline development preamble. Production keeps
      // the strict script policy from index.html.
      return command === 'serve'
        ? html.replace("script-src 'self';", "script-src 'self' 'unsafe-inline';")
        : html;
    },
  }],
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
}));
