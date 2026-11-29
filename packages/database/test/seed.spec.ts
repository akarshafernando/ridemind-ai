import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { seedTrips } from '../src/seed';
import {
  assertSafeDestructiveTestDatabase,
  createTestPgPool,
} from '../src/test-db';

function loadRepoEnv(): void {
  const envPath = path.resolve(__dirname, '../../../.env');
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadRepoEnv();

describe('Database Seeding Unit', () => {
  it('exports seedTrips function for parameterized batch SQL seeding', () => {
    expect(seedTrips).toBeDefined();
    expect(typeof seedTrips).toBe('function');
  });
});

describe('Database Seeding Integration', () => {
  let pool: Pool;
  const testCsvPath = path.resolve(__dirname, 'fixtures/test_sample_100.csv');

  beforeAll(async () => {
    pool = createTestPgPool();
    try {
      await pool.query('SELECT 1');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Postgres is not reachable during database tests (${message}). Start Postgres, run pnpm db:test:prepare and ensure TEST_DATABASE_URL is configured.`,
      );
    }
    await assertSafeDestructiveTestDatabase(pool);
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('verifies idempotent behavior on empty/seeded table', async () => {
    await pool.query('SELECT COUNT(*)::int FROM trips');

    if (fs.existsSync(testCsvPath)) {
      const firstRun = await seedTrips({ pool, csvPath: testCsvPath, force: true });
      expect(firstRun.skipped).toBe(false);

      const countRes = await pool.query<{ count: string }>(
        'SELECT COUNT(*)::int AS count FROM trips',
      );
      expect(parseInt(countRes.rows[0].count, 10)).toBeGreaterThan(0);

      // Second run without force must skip
      const secondRun = await seedTrips({ pool, csvPath: testCsvPath, force: false });
      expect(secondRun.skipped).toBe(true);
      expect(secondRun.inserted).toBe(0);
    }
  });
});
