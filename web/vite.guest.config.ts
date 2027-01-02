import { defineConfig, mergeConfig } from 'vite';
import appConfig from './vite.config';

/**
 * The guest page as a relay serves it. All its files are under `/p/`, because `/assets/` on the
 * shared relay's domain belongs to the demo, and it leaves the dashboard's code out.
 */
export default mergeConfig(
  appConfig,
  defineConfig({
    base: '/p/',
    // The icon is an asset here: `/p/favicon.svg` would be the page of a party.
    publicDir: false,
    build: {
      outDir: 'dist/p',
      emptyOutDir: true,
      // In place of the pages of the dashboard.
      rollupOptions: { input: 'guest.html' },
    },
  }),
);
