import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { backendUrl } from './src/api';

export default defineConfig(({ command, mode }) => {
  const apiOrigin = backendUrl(
    loadEnv(mode, process.cwd(), 'VITE_').VITE_API_URL || 'http://127.0.0.1:3001',
  );
  return {
    plugins: [
      react(),
      {
        name: 'desktop-development-csp',
        transformIndexHtml(html) {
          // React Refresh injects an inline development preamble. Production keeps
          // the strict script policy from index.html.
          html = html.replace("connect-src 'self'", `connect-src 'self' ${apiOrigin}`);
          return command === 'serve'
            ? html.replace("script-src 'self';", "script-src 'self' 'unsafe-inline';")
            : html;
        },
      },
    ],
    base: './',
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
    },
  };
});
