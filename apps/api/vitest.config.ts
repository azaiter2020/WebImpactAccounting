import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./src/test/setup.ts'],
    // Integration suites build the whole app (DB pools, pg-boss, Redis) per file.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
