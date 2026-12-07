import { describe, expect, it } from 'vitest';
import { readdirSync } from 'fs';
import { MIGRATIONS_DIR, computeChecksum, loadMigrations, parseMigration } from './migrate.js';

describe('parseMigration', () => {
  const sql = `-- Migration: example
-- UP migration
CREATE TABLE t (id int);

-- DOWN migration
-- DOWN
DROP TABLE t;
`;

  it('splits at the exact "-- DOWN" line, not the "-- DOWN migration" comment', () => {
    const m = parseMigration('20260101000000_create_t.sql', sql);
    expect(m.version).toBe('20260101000000');
    expect(m.name).toBe('create_t');
    expect(m.up).toContain('CREATE TABLE t');
    expect(m.up).not.toContain('DROP TABLE');
    expect(m.down).toBe('DROP TABLE t;');
  });

  it('keeps multi-part names', () => {
    expect(parseMigration('20260101000000_add_fx_rate_table.sql', sql).name).toBe('add_fx_rate_table');
  });

  it('checksums cover both directions', () => {
    const m = parseMigration('20260101000000_create_t.sql', sql);
    expect(m.checksum).toBe(computeChecksum(m.up, m.down));
    expect(parseMigration('20260101000000_create_t.sql', sql.replace('DROP TABLE t', 'DROP TABLE t CASCADE')).checksum)
      .not.toBe(m.checksum);
  });

  it('rejects files without exactly one separator', () => {
    expect(() => parseMigration('20260101000000_x.sql', 'CREATE TABLE t (id int);')).toThrow("exactly one '-- DOWN'");
    expect(() => parseMigration('20260101000000_x.sql', `${sql}\n-- DOWN\nSELECT 1;`)).toThrow("exactly one '-- DOWN'");
  });

  it('requires a version prefix', () => {
    expect(() => parseMigration('_x.sql', sql)).toThrow('version prefix');
  });
});

describe('repository migrations', () => {
  it('all parse, with unique, ordered 14-digit versions and non-empty up/down', async () => {
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'));
    const migrations = await loadMigrations();

    expect(migrations).toHaveLength(files.length);
    const versions = migrations.map((m) => m.version);
    expect(new Set(versions).size).toBe(versions.length);
    expect([...versions].sort()).toEqual(versions);
    for (const m of migrations) {
      expect(m.version, m.name).toMatch(/^\d{14}$/);
      expect(m.up.trim().length, `${m.version} up`).toBeGreaterThan(0);
      expect(m.down.length, `${m.version} down`).toBeGreaterThan(0);
    }
  });
});
