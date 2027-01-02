import { defineConfig, mergeConfig } from 'vitest/config';
import baseConfig from '../vitest.config.base.js';

/** Only `test/puck/compare-versions.tsx`, which says how to run it; the ordinary suite does not include it. */
export default mergeConfig(
  baseConfig,
  defineConfig({
    esbuild: { jsx: 'automatic', jsxImportSource: 'react' },
    oxc: { jsx: { runtime: 'automatic', importSource: 'react' } },
    test: {
      name: 'puck-versions',
      environment: 'jsdom',
      include: ['test/puck/compare-versions.tsx'],
      setupFiles: ['./test/setup.ts'],
      testTimeout: 600_000,
    },
  }),
);
