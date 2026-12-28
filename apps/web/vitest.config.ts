import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The Playwright tests (e2e/) have their own runner.
    include: ['src/**/*.test.ts'],
    setupFiles: ['./src/test-setup.ts'],
  },
});
