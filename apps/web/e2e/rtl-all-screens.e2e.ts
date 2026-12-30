import { expect, test } from '@playwright/test';
import { SECTIONS } from '../src/lib/navigation';
import { accessibilityProblems } from './a11y';
import { openApp } from './support';
import { callProblems, unpublished } from './contract';

/**
 * Right-to-left layout of every screen in the menu (T-019). The screenshots in
 * rtl.e2e.ts cover a few screens in detail; this walks all of them in Arabic and
 * checks what must hold on any screen: the page reads right to left, the menu is
 * on the right, the screen has its heading, and nothing pushes the page sideways.
 * Calls without a fixture get a 404, so most screens show their error or empty
 * state here; the layout must hold in those states too. The automated accessibility
 * check (a11y.ts, T-021) runs on each as well; a11y.e2e.ts covers screens with data.
 * Every call a screen makes must be a method and path the API publishes (contract.ts).
 * Platform screens are left out: they need the platform operator, not a tenant user.
 */
const screens = SECTIONS.flatMap((section) => section.links).filter((link) => !link.platform);

test.describe('every screen in Arabic', () => {
  for (const link of screens) {
    test(`${link.href}`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const app = await openApp(page, link.href, { locale: 'ar' });
      const heading = page.locator('main.main h1').first();
      await expect(heading).toBeVisible();
      await page.waitForLoadState('networkidle');
      // Down to the end and back: parts far down a long screen load when they come near (WhenNear).
      await expect(async () => {
        await page.evaluate(() => globalThis.document.querySelector('.panel.waiting')?.scrollIntoView());
        expect(await page.locator('.panel.waiting').count()).toBe(0);
      }).toPass({ intervals: [50], timeout: 20_000 });
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => globalThis.scrollTo(0, 0));

      const layout = await page.evaluate(() => {
        const doc = globalThis.document;
        const menu = doc.querySelector('aside.sidebar')!.getBoundingClientRect();
        const main = doc.querySelector('main.main')!;
        const box = main.getBoundingClientRect();
        const h1 = main.querySelector('h1')!.getBoundingClientRect();
        return {
          direction: globalThis.getComputedStyle(main).direction,
          menuOnRight: menu.left >= box.right - 1,
          headingStartsRight: box.right - h1.right < box.width / 3,
          sideways: doc.scrollingElement!.scrollWidth - doc.scrollingElement!.clientWidth,
        };
      });
      expect(layout).toEqual({ direction: 'rtl', menuOnRight: true, headingStartsRight: true, sideways: 0 });
      expect(errors, 'errors thrown in the page').toEqual([]);
      expect(await accessibilityProblems(page)).toEqual([]);
      app.expectAllPublished();
    });
  }
});

// The pages carry a Content Security Policy (next.config.js), and openApp's checks fail on
// what it blocks. A load from another origin (a reserved .invalid name, so nothing is
// fetched even if it were allowed) must be blocked and reported.
test('the Content Security Policy blocks a load from another origin, and the checks report it', async ({ page }) => {
  const app = await openApp(page, '/');
  await expect(page.locator('main.main h1').first()).toBeVisible();
  await page.evaluate(() => {
    const img = globalThis.document.createElement('img');
    img.src = 'https://csp-check.invalid/x.png';
    globalThis.document.body.append(img);
  });
  await expect.poll(() => {
    try {
      app.expectAllPublished();
      return 'nothing reported';
    } catch (error) {
      return String(error);
    }
  }).toMatch(/Content Security Policy/);
});

test('the contract check finds a wrong path, method, query, body or fixture', () => {
  expect(unpublished('GET', '/api/v1/entities/e1/journals')).toBeNull();
  expect(unpublished('GET', '/api/v1/audit/')).toBeNull();
  expect(unpublished('GET', '/api/v1/entities/e1/journalz')).toMatch(/no such route/);
  expect(unpublished('DELETE', '/api/v1/entities/e1/journals')).toMatch(/the route takes GET, POST/);
  const url = (path: string) => new URL(`http://localhost${path}`);
  expect(callProblems({ method: 'POST', url: url('/api/v1/login'), body: { email: 'a@b.c', password: 'x' }, status: 200, answer: { accessToken: 't', user: { email: 'a@b.c', firstName: 'A', id: '1', lastName: 'B', mfaEnabled: false, passwordChangeRequired: false, roles: [], tenantId: 't' } } })).toEqual([]);
  expect(callProblems({ method: 'GET', url: url('/api/v1/entities/e1/journals?statuz=POSTED') })).toEqual(['GET /api/v1/entities/e1/journals: query parameter statuz is not one the API takes']);
  expect(callProblems({ method: 'POST', url: url('/api/v1/login'), body: { email: 'a@b.c', pasword: 'x' } })).toEqual([
    'POST /api/v1/login: body lacks required password',
    'POST /api/v1/login: body field pasword is not one the API takes',
  ]);
  expect(callProblems({ method: 'GET', url: url('/api/v1/entities/e1/journals'), status: 200, answer: { journals: [{ id: 'j1' }], nextCursor: null } }))
    .toContain('GET /api/v1/entities/e1/journals: the 200 answer lacks journals[0].status, which the API always returns');
});
