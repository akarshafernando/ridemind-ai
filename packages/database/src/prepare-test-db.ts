import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createPgPool } from './index';
import {
  TEST_DATABASE_NAME,
  TEST_MARKER_LABEL,
  TEST_MARKER_TABLE,
  getTestDatabaseUrl,
} from './test-db';

/**
 * Prepare an isolated database for destructive seed tests.
 *
 * Run with `pnpm db:test:prepare` after exporting the repo-root .env. The
 * script refuses any TEST_DATABASE_URL that is not ridemind_test, creates the
 * database from the same server's `postgres` maintenance database, applies
 * migrations with DATABASE_URL temporarily pointed at the test database, and
 * inserts the marker row required by assertSafeDestructiveTestDatabase.
 */
export async function prepareTestDatabase(): Promise<void> {
  const testUrl = getTestDatabaseUrl();
  const maintenanceUrl = new URL(testUrl);
  maintenanceUrl.pathname = '/postgres';

  const adminPool = createPgPool({
    connectionString: maintenanceUrl.toString(),
    statementTimeoutMs: 0,
    max: 1,
  });

  try {
    const existing = await adminPool.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE datname = $1',
      [TEST_DATABASE_NAME],
    );
    if (existing.rowCount === 0) {
      await adminPool.query(`CREATE DATABASE "${TEST_DATABASE_NAME}"`);
      console.log(`Created test database ${TEST_DATABASE_NAME}`);
    } else {
      console.log(`Test database ${TEST_DATABASE_NAME} already exists`);
    }
  } finally {
    await adminPool.end();
  }

  const packageRoot = path.resolve(__dirname, '..');
  const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const migrate = spawnSync(pnpm, ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: packageRoot,
    env: { ...process.env, DATABASE_URL: testUrl },
    stdio: 'inherit',
  });
  if (migrate.status !== 0) {
    throw new Error(
      `pnpm exec prisma migrate deploy failed for ${TEST_DATABASE_NAME} (status ${migrate.status ?? 'unknown'}).`,
    );
  }

  const testPool = createPgPool({
    connectionString: testUrl,
    statementTimeoutMs: 0,
    max: 1,
  });
  try {
    await testPool.query(`
      CREATE TABLE IF NOT EXISTS ${TEST_MARKER_TABLE} (
        id integer PRIMARY KEY CHECK (id = 1),
        label text NOT NULL CHECK (label = '${TEST_MARKER_LABEL}')
      )
    `);
    await testPool.query(
      `INSERT INTO ${TEST_MARKER_TABLE} (id, label) VALUES (1, $1)
       ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label`,
      [TEST_MARKER_LABEL],
    );
  } finally {
    await testPool.end();
  }

  console.log(`Test database ${TEST_DATABASE_NAME} is migrated and marked.`);
}

if (require.main === module) {
  prepareTestDatabase().catch((err: unknown) => {
    console.error(`Failed to prepare ${TEST_DATABASE_NAME}:`, err);
    process.exit(1);
  });
}
