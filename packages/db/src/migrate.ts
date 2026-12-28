/// <reference types="node" />
import type { Pool } from 'pg';
import pg from 'pg';
const { Pool: PoolClass } = pg;
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { join, extname, basename, resolve } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { createHash } from 'crypto';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const MIGRATIONS_DIR = join(__dirname, '..', '..', '..', 'migrations');

export const MigrationSchema = z.object({
  version: z.string(),
  name: z.string(),
  up: z.string(),
  down: z.string(),
  checksum: z.string(),
  requiresDowntime: z.boolean().default(false),
  estimatedDurationMs: z.number().default(0),
  affectedTables: z.array(z.string()).default([]),
});

export type Migration = z.infer<typeof MigrationSchema>;

interface MigrationRecord {
  version: string;
  name: string;
  checksum: string;
  applied_at: Date;
  execution_time_ms: number;
  success: boolean;
}

function getPool(): Pool {
  const databaseUrl = process.env['DATABASE_URL'] ?? '';
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }
  return new PoolClass({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });
}

export function computeChecksum(up: string, down: string): string {
  return createHash('sha256').update(up + down).digest('hex');
}

function parseMigrationFile(filePath: string): Migration {
  return parseMigration(basename(filePath), readFileSync(filePath, 'utf-8'));
}

/** Parses a migration from its file name and contents (no I/O). */
export function parseMigration(fileName: string, content: string): Migration {
  const fileNameParts = fileName.split('_');
  const version = fileNameParts[0] ?? '';
  const name = fileNameParts.slice(1).join('_').replace('.sql', '');

  if (!version) {
    throw new Error(`Migration ${fileName} must have a version prefix`);
  }

  // Split at the exact rollback separator line. An explanatory
  // "-- DOWN migration" line must not be treated as a separator.
  const separatorMatches = [...content.matchAll(/^-- DOWN\s*$/gm)];
  if (separatorMatches.length !== 1) {
    throw new Error(`Migration ${fileName} must have exactly one '-- DOWN' separator`);
  }

  const separatorIndex = separatorMatches[0]!.index ?? -1;
  if (separatorIndex < 0) {
    throw new Error(`Migration ${fileName} is missing a '-- DOWN' separator`);
  }

  const up = content.slice(0, separatorIndex);
  const down = content.slice(separatorIndex).replace(/^-- DOWN\s*$/m, '').trim();
  const checksum = computeChecksum(up, down);

  return {
    version,
    name: name.replace('.sql', ''),
    up,
    down,
    checksum,
    requiresDowntime: false,
    estimatedDurationMs: 0,
    affectedTables: [],
  };
}

/** One run at a time: a second one waits, then finds what is left to do. Held by its own connection, so it goes if the run dies. */
const RUN_LOCK = 'impact-erp:migrations';

async function oneRunAtATime<T>(pool: Pool, run: () => Promise<T>): Promise<T> {
  const holder = await pool.connect();
  try {
    const free = await holder.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(hashtext($1)) AS locked', [RUN_LOCK]);
    if (!free.rows[0]!.locked) {
      console.log('⏳ Another migration run is in progress: waiting for it to finish');
      await holder.query('SELECT pg_advisory_lock(hashtext($1))', [RUN_LOCK]);
    }
    return await run();
  } finally {
    // Closing the connection lets the lock go.
    holder.release(true);
  }
}

async function ensureMigrationsTable(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(50) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      checksum VARCHAR(64) NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      execution_time_ms INT NOT NULL,
      success BOOLEAN NOT NULL
    );
  `);
}

async function getAppliedMigrations(pool: Pool): Promise<MigrationRecord[]> {
  const result = await pool.query<MigrationRecord>(
    'SELECT version, name, checksum, applied_at, execution_time_ms, success FROM schema_migrations ORDER BY version'
  );
  return result.rows;
}

export async function loadMigrations(): Promise<Migration[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter(f => extname(f) === '.sql')
    .sort((a, b) => a.localeCompare(b));

  return files.map(f => parseMigrationFile(join(MIGRATIONS_DIR, f)));
}

async function applyMigration(pool: Pool, migration: Migration): Promise<void> {
  const client = await pool.connect();
  const startTime = Date.now();

  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '30s'; SET LOCAL statement_timeout = '10min';`);

    // Execute UP migration
    await client.query(migration.up);

    const executionTime = Date.now() - startTime;

    // Record migration
    await client.query(
      `INSERT INTO schema_migrations (version, name, checksum, execution_time_ms, success)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (version) DO UPDATE SET
         name = EXCLUDED.name,
         checksum = EXCLUDED.checksum,
         execution_time_ms = EXCLUDED.execution_time_ms,
         success = EXCLUDED.success`,
      [migration.version, migration.name, migration.checksum, executionTime, true]
    );

    await client.query('COMMIT');
    console.log(`✅ Applied migration ${migration.version}: ${migration.name} (${executionTime}ms)`);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error(`❌ Failed migration ${migration.version}: ${error}`);
    throw error;
  } finally {
    client.release();
  }
}

async function rollbackMigration(pool: Pool, migration: Migration): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query(migration.down);

    await client.query('DELETE FROM schema_migrations WHERE version = $1', [migration.version]);
    await client.query('COMMIT');
    console.log(`✅ Rolled back migration ${migration.version}: ${migration.name}`);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error(`❌ Failed to rollback migration ${migration.version}: ${error}`);
    throw error;
  } finally {
    client.release();
  }
}

async function verifyMigration(pool: Pool, migration: Migration): Promise<void> {
  const record = await pool.query(
    'SELECT checksum, success FROM schema_migrations WHERE version = $1',
    [migration.version]
  );

  if (record.rows.length === 0) {
    throw new Error(`Migration ${migration.version} not found in schema_migrations`);
  }

  const recordRow = record.rows[0];
  if (!recordRow.success) {
    throw new Error(`Migration ${migration.version} was not applied successfully`);
  }

  if (recordRow.checksum !== migration.checksum) {
    throw new Error(
      `Checksum mismatch for migration ${migration.version}: expected ${migration.checksum}, got ${recordRow.checksum}`
    );
  }
}

export async function migrateUp(): Promise<void> {
  const pool = getPool();
  console.log('🔄 Starting migration up...');

  try {
    await oneRunAtATime(pool, () => applyPending(pool));
  } finally {
    await pool.end();
  }
}

async function applyPending(pool: Pool): Promise<void> {
  await ensureMigrationsTable(pool);
  const migrations = await loadMigrations();
  const applied = await getAppliedMigrations(pool);

  const appliedVersions = new Set(applied.map(m => m.version));
  const pending = migrations.filter(m => !appliedVersions.has(m.version));

  if (pending.length === 0) {
    console.log('✅ No pending migrations');
    return;
  }

  console.log(`📋 Found ${pending.length} pending migrations`);

  for (const migration of pending) {
    await applyMigration(pool, migration);
    await verifyMigration(pool, migration);
  }

  console.log('✅ All migrations applied successfully');
}

export async function migrateDown(version?: string): Promise<void> {
  const pool = getPool();
  console.log('🔄 Starting migration down...');

  try {
    await oneRunAtATime(pool, () => rollBackTo(pool, version));
  } finally {
    await pool.end();
  }
}

async function rollBackTo(pool: Pool, version?: string): Promise<void> {
  await ensureMigrationsTable(pool);
  const migrations = await loadMigrations();
  const applied = await getAppliedMigrations(pool);

  if (applied.length === 0) {
    console.log('✅ No migrations to rollback');
    return;
  }

  const lastAppliedIndex = applied.length - 1;
  const lastApplied = applied[lastAppliedIndex]!;
  const targetVersion = version || lastApplied.version;
  const targetIndex = migrations.findIndex(m => m.version === targetVersion);

  if (targetIndex === -1) {
    throw new Error(`Migration version ${targetVersion} not found`);
  }

  // Rollback in reverse order
  for (let i = lastAppliedIndex; i >= targetIndex; i--) {
    const appliedRecord = applied[i]!;
    const migration = migrations.find(m => m.version === appliedRecord.version);
    if (!migration) {
      throw new Error(`Migration ${appliedRecord.version} not found in migration files`);
    }
    await rollbackMigration(pool, migration);
  }

  console.log('✅ Rollback completed successfully');
}

export async function migrateStatus(): Promise<void> {
  const pool = getPool();

  try {
    await ensureMigrationsTable(pool);
    const migrations = await loadMigrations();
    const applied = await getAppliedMigrations(pool);

    console.log('📋 Migration Status:');
    console.log('====================');

    for (const migration of migrations) {
      const appliedRecord = applied.find(a => a.version === migration.version);
      const status = appliedRecord ? (appliedRecord.success ? '✅ Applied' : '❌ Failed') : '⏳ Pending';
      const checksumMatch = appliedRecord && appliedRecord.checksum === migration.checksum ? '✅' : '❌';
      console.log(`${migration.version} | ${migration.name.padEnd(50)} | ${status} | Checksum: ${checksumMatch}`);
    }

    const pending = migrations.filter(m => !applied.some(a => a.version === m.version));
    console.log(`\n📊 Summary: ${applied.filter(a => a.success).length}/${migrations.length} applied, ${pending.length} pending`);
  } finally {
    await pool.end();
  }
}

/**
 * Records every migration up to and including `version` as applied, without
 * running it. For databases whose schema was applied outside this runner
 * (e.g. by the psql scripts in /scripts). Already-recorded versions are left as is.
 */
export async function migrateBaseline(version: string): Promise<void> {
  const pool = getPool();
  try {
    await oneRunAtATime(pool, () => recordBaseline(pool, version));
  } finally {
    await pool.end();
  }
}

async function recordBaseline(pool: Pool, version: string): Promise<void> {
  await ensureMigrationsTable(pool);
  const migrations = await loadMigrations();
  if (!migrations.some(m => m.version === version)) {
    throw new Error(`Migration version ${version} not found`);
  }
  let recorded = 0;
  for (const m of migrations.filter(m => m.version <= version)) {
    const result = await pool.query(
      `INSERT INTO schema_migrations (version, name, checksum, execution_time_ms, success)
       VALUES ($1, $2, $3, 0, true)
       ON CONFLICT (version) DO NOTHING`,
      [m.version, m.name, m.checksum]
    );
    recorded += result.rowCount ?? 0;
  }
  console.log(`✅ Baseline at ${version}: recorded ${recorded} migration(s) as applied`);
}

export async function migrateCreate(name: string): Promise<void> {
  const version = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
  const fileName = `${version}_${name.toLowerCase().replace(/\s+/g, '_')}.sql`;
  const filePath = join(MIGRATIONS_DIR, fileName);

  const template = `-- Migration: ${name}
-- Version: ${version}
-- Created: ${new Date().toISOString()}

-- UP migration
-- Write your forward migration SQL here

-- Example:
-- CREATE TABLE example (
--   id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
--   name VARCHAR(255) NOT NULL,
--   created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
-- );

-- DOWN migration
-- Write your rollback SQL here

-- DOWN
-- DROP TABLE IF EXISTS example;
`;

  if (existsSync(filePath)) {
    throw new Error(`Migration file already exists: ${filePath}`);
  }

  writeFileSync(filePath, template);
  console.log(`✅ Created migration: ${filePath}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0];

  switch (command) {
    case 'up':
      await migrateUp();
      break;
    case 'down':
      await migrateDown(args[1]);
      break;
    case 'status':
      await migrateStatus();
      break;
    case 'baseline':
      if (!args[1]) {
        console.error('Usage: npm run migrate:baseline <version>');
        process.exit(1);
      }
      await migrateBaseline(args[1]);
      break;
    case 'create':
      if (!args[1]) {
        console.error('Usage: npm run migrate:create <name>');
        process.exit(1);
      }
      await migrateCreate(args[1]);
      break;
    default:
      console.log('Usage:');
      console.log('  npm run migrate:up          - Apply all pending migrations');
      console.log('  npm run migrate:down [ver]  - Rollback to version (or last)');
      console.log('  npm run migrate:status      - Show migration status');
      console.log('  npm run migrate:create <name> - Create new migration file');
      console.log('  npm run migrate:baseline <ver> - Mark migrations up to <ver> as applied without running them');
      process.exit(1);
  }
}

// Run only when executed directly (node dist/migrate.js ...), not when imported.
const isEntryPoint = process.argv[1] !== undefined && resolve(process.argv[1]) === __filename;
if (isEntryPoint) main().catch(error => {
  console.error('❌ Migration failed:', error);
  process.exit(1);
});