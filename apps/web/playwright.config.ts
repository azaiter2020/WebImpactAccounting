import { defineConfig } from '@playwright/test';

/**
 * Visual regression tests (T-042): key screens in Arabic (right to left) and
 * English, compared with saved screenshots. The API is not needed: every
 * /api/v1 call is answered from e2e/fixtures, so the pictures do not move
 * with the dev database. Screenshots differ by operating system (fonts), so
 * each platform keeps its own baselines; make them with
 * `npm run test:e2e -- --update-snapshots` and look at them before committing.
 *
 * E2E_BASE_URL: a web app already running elsewhere (default: start or reuse `next dev` on :3000;
 * with CI set, `next start` on a build made beforehand).
 * PW_CHANNEL: an installed browser (default: Edge on Windows, Playwright's Chromium elsewhere).
 */
const baseURL = process.env['E2E_BASE_URL'] ?? 'http://localhost:3000';
const channel = process.env['PW_CHANNEL'] ?? (process.platform === 'win32' ? 'msedge' : undefined);

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFileName}/{arg}-{platform}{ext}',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  // One retry in CI: a test that only passes on the retry is reported as flaky, not hidden.
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 60_000,
  expect: {
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.002,
      animations: 'disabled',
      caret: 'hide',
      stylePath: './e2e/screenshot.css',
    },
  },
  use: {
    baseURL,
    ...(channel ? { channel } : {}),
    viewport: { width: 1440, height: 1000 },
    timezoneId: 'Asia/Beirut',
    locale: 'en-US',
    trace: 'retain-on-failure',
  },
  ...(process.env['E2E_BASE_URL'] ? {} : {
    // CI tests the production build (`npm run build` first); locally the dev server is reused or started.
    webServer: { command: process.env['CI'] ? 'npm run start' : 'npm run dev', url: baseURL, reuseExistingServer: !process.env['CI'], timeout: 120_000 },
  }),
});
