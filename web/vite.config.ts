import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** Where bside runs, e.g. a demo on another port. */
const API_TARGET = process.env.BSIDE_API ?? 'http://127.0.0.1:8787';

const { version: APP_VERSION } = JSON.parse(
  readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'),
) as { version: string };

/**
 * Every build gives its files other names, and the ones of before would stay and get into the binary
 * as well. `emptyOutDir` is no way out: Git keeps `dist/.gitkeep`, without which Cargo finds no
 * folder. The guest page inherits this and only clears its own folder.
 */
function clearOldAssets(): Plugin {
  let assets = '';
  return {
    name: 'bside:clear-old-assets',
    apply: 'build',
    configResolved({ root, build }) {
      assets = path.resolve(root, build.outDir, build.assetsDir);
    },
    // Not earlier, so that a build with a mistake in the code leaves the last one as it is.
    renderStart() {
      rmSync(assets, { recursive: true, force: true });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), clearOldAssets()],
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/embed': {
        target: API_TARGET,
        changeOrigin: true,
      },
      '/demo-art': {
        target: API_TARGET,
        changeOrigin: true,
      },
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
        // changeOrigin rewrites Host but not Origin, and the backend rejects POST/PATCH requests
        // whose Origin doesn't match Host (CSRF protection). Present requests made by this dev
        // page as same-origin; leave any other Origin as-is so the backend still rejects
        // cross-site requests sent through the dev server.
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            const { origin, host } = req.headers;
            if (origin && host && origin.replace(/^https?:\/\//, '') === host) {
              proxyReq.setHeader('origin', API_TARGET);
            }
          });
        },
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    rollupOptions: {
      // The dashboard, and the window of the mini player with what both need in common files.
      input: { index: 'index.html', mini: 'mini.html' },
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (
            id.includes('/node_modules/react-dom/') ||
            id.includes('/node_modules/react/') ||
            id.includes('/node_modules/scheduler/') ||
            // Every component uses it, and so do the charts. Left alone, it lands in their file and
            // each start loads all of them.
            id.includes('/node_modules/clsx/')
          ) {
            return 'vendor-react';
          }
          if (
            id.includes('/node_modules/motion/') ||
            id.includes('/node_modules/motion-dom/') ||
            id.includes('/node_modules/motion-utils/') ||
            id.includes('/node_modules/framer-motion/')
          ) {
            return 'vendor-motion';
          }
          if (
            id.includes('/node_modules/@radix-ui/') ||
            id.includes('/node_modules/@floating-ui/')
          ) {
            return 'vendor-radix';
          }
          if (
            id.includes('/node_modules/recharts/') ||
            id.includes('/node_modules/recharts-scale/') ||
            id.includes('/node_modules/d3-') ||
            id.includes('/node_modules/lodash/') ||
            id.includes('/node_modules/decimal.js-light/') ||
            id.includes('/node_modules/react-smooth/') ||
            id.includes('/node_modules/victory-vendor/') ||
            id.includes('/node_modules/fast-equals/')
          ) {
            return 'vendor-charts';
          }
          return undefined;
        },
      },
    },
  },
});
