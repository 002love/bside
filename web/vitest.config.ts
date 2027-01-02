import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

// Reuse the app's Vite config (plugins + `@` alias) so tests resolve imports
// exactly like the app does. Tests are pure logic, so the default `node`
// environment is enough; no DOM emulation is installed.
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'node',
      include: ['src/**/*.test.{ts,tsx}', 'vite.assets.test.ts'],
      restoreMocks: true,
      unstubGlobals: true,
    },
  }),
);
