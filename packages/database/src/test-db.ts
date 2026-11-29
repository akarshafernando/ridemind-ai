import { Pool } from 'pg';
import { createPgPool } from './index';

export const TEST_DATABASE_NAME = 'ridemind_test';
export const TEST_MARKER_LABEL = 'ridemind_test';
export const TEST_MARKER_TABLE = 'ridemind_test_marker';

/** Resolve TEST_DATABASE_URL and reject every database except ridemind_test. */
export function getTestDatabaseUrl(): string {
  const raw = process.env.TEST_DATABASE_URL;
  if (!raw) {
    throw new Error(
      'TEST_DATABASE_URL is required for destructive database tests; refusing to fall back to DATABASE_URL.',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('TEST_DATABASE_URL is not a valid PostgreSQL connection URL.');
  }

  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (name !== TEST_DATABASE_NAME) {
    throw new Error(
      `Safety guard aborted: expected TEST_DATABASE_URL database '${TEST_DATABASE_NAME}', got '${name || 'unknown'}'.`,
    );
  }
  return raw;
}

/** Create a pg pool that can only point at the prepared test database. */
export function createTestPgPool(): Pool {
  return createPgPool({
    connectionString: getTestDatabaseUrl(),
    statementTimeoutMs: 0,
  });
}

/**
 * Destructive seed tests must prove three things before writing:
 * the configured URL is ridemind_test, current_database() agrees, and the
 * marker table carries the exact expected label.
 */
export async function assertSafeDestructiveTestDatabase(pool: Pool): Promise<void> {
  getTestDatabaseUrl();

  const dbRes = await pool.query<{ current_database: string }>(
    'SELECT current_database()',
  );
  const dbName = dbRes.rows[0]?.current_database;
  if (dbName !== TEST_DATABASE_NAME) {
    throw new Error(
      `Safety guard aborted: expected current_database() to be '${TEST_DATABASE_NAME}', got '${dbName ?? 'unknown'}'.`,
    );
  }

  const tableRes = await pool.query<{ marker_table: string | null }>(
    `SELECT to_regclass('public.${TEST_MARKER_TABLE}')::text AS marker_table`,
  );
  if (!tableRes.rows[0]?.marker_table) {
    throw new Error(
      `Safety guard aborted: marker table 'public.${TEST_MARKER_TABLE}' is missing in '${TEST_DATABASE_NAME}'. Run pnpm db:test:prepare.`,
    );
  }

  const markerRes = await pool.query<{ label: string | null }>(
    `SELECT label FROM ${TEST_MARKER_TABLE} WHERE id = 1`,
  );
  if (markerRes.rows[0]?.label !== TEST_MARKER_LABEL) {
    throw new Error(
      `Safety guard aborted: expected marker label '${TEST_MARKER_LABEL}', got '${markerRes.rows[0]?.label ?? 'none'}'.`,
    );
  }
}
