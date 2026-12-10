import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { buildCspPolicy } from './electron/security/csp';

function productionCspPlugin(): Plugin {
  return {
    name: 'mythos-production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      const strictCsp = buildCspPolicy({ isDev: false });
      return html.replace(
        /<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*"\s*\/?>/i,
        `<meta\n      http-equiv="Content-Security-Policy"\n      content="${strictCsp}"\n    />`
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), productionCspPlugin()],
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
