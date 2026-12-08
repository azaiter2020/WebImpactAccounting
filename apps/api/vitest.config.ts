import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./src/test/setup.ts'],
    // Integration suites build the whole app (DB pools, pg-boss, Redis) per file.
    // Each file can open ~40 Postgres connections (app 20 + system 10 + pg-boss
    // + fixtures), and Postgres allows 100 by default, so cap the files that run
    // at once or setup fails with "sorry, too many clients already".
    maxWorkers: 3,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
