import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { integrationEnabled } from '../../test/fixtures.js';

/**
 * Every permission a tenant member can hold is described in English and Arabic on the
 * web (lib/i18n.ts and i18n-ar.ts, perm.<module>.<action>): the Duty separation screen lists them.
 * A permission added by a migration without its words fails here.
 */
describe.skipIf(!integrationEnabled)('permission labels', () => {
  const owner = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 1 });
  afterAll(() => owner.end());

  it('has English and Arabic words for every tenant permission', async () => {
    const catalogue = ['i18n.ts', 'i18n-ar.ts']
      .map((file) => readFileSync(fileURLToPath(new URL(`../../../../web/src/lib/${file}`, import.meta.url)), 'utf8')).join('\n');
    const { rows } = await owner.query(`SELECT module || '.' || action AS name FROM permission WHERE module <> 'platform' ORDER BY 1`);
    expect(rows.length).toBeGreaterThan(100);
    const missing = rows
      .map((r: { name: string }) => r.name)
      .filter((name: string) => catalogue.split(`  'perm.${name}':`).length !== 3);
    expect(missing).toEqual([]);
  });
});
