import { Pool } from 'pg';
import {
  TEST_DATABASE_NAME,
  assertSafeDestructiveTestDatabase,
  createTestPgPool,
  getTestDatabaseUrl,
} from '../src/test-db';

const GOOD_URL = `postgresql://ridemind:ridemind_local_password@localhost:5434/${TEST_DATABASE_NAME}?schema=public`;

function fakePool(responses: unknown[][]): { pool: Pool; query: jest.Mock } {
  const query = jest.fn();
  responses.forEach((response) => query.mockResolvedValueOnce({ rows: response }));
  return { pool: { query } as unknown as Pool, query };
}

const markerTableRows = [{ marker_table: 'ridemind_test_marker' }];
const correctDbRows = [{ current_database: TEST_DATABASE_NAME }];

describe('destructive test database guard (unit)', () => {
  const original = process.env.TEST_DATABASE_URL;

  afterEach(() => {
    if (original === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = original;
  });

  it('refuses a missing TEST_DATABASE_URL with no fallback', () => {
    delete process.env.TEST_DATABASE_URL;
    expect(() => getTestDatabaseUrl()).toThrow(/TEST_DATABASE_URL is required/);
  });

  it('refuses any database name other than ridemind_test', () => {
    process.env.TEST_DATABASE_URL =
      'postgresql://ridemind:ridemind_local_password@localhost:5434/ridemind?schema=public';
    expect(() => getTestDatabaseUrl()).toThrow(/Safety guard aborted/);
  });

  it('accepts the exact ridemind_test database name', () => {
    process.env.TEST_DATABASE_URL = GOOD_URL;
    expect(getTestDatabaseUrl()).toBe(GOOD_URL);
  });

  it('rejects the wrong current_database() before checking the marker', async () => {
    process.env.TEST_DATABASE_URL = GOOD_URL;
    const { pool, query } = fakePool([[{ current_database: 'ridemind' }]]);

    await expect(assertSafeDestructiveTestDatabase(pool)).rejects.toThrow(
      /expected current_database\(\) to be 'ridemind_test'/,
    );
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('rejects a missing marker table', async () => {
    process.env.TEST_DATABASE_URL = GOOD_URL;
    const { pool } = fakePool([correctDbRows, [{ marker_table: null }]]);

    await expect(assertSafeDestructiveTestDatabase(pool)).rejects.toThrow(
      /marker table .* is missing/,
    );
  });

  it('rejects a wrong marker label', async () => {
    process.env.TEST_DATABASE_URL = GOOD_URL;
    const { pool } = fakePool([
      correctDbRows,
      markerTableRows,
      [{ label: 'not_test' }],
    ]);

    await expect(assertSafeDestructiveTestDatabase(pool)).rejects.toThrow(
      /expected marker label 'ridemind_test'/,
    );
  });

  it('allows writes only when name, marker table and label all agree', async () => {
    process.env.TEST_DATABASE_URL = GOOD_URL;
    const { pool } = fakePool([
      correctDbRows,
      markerTableRows,
      [{ label: 'ridemind_test' }],
    ]);

    await expect(assertSafeDestructiveTestDatabase(pool)).resolves.toBeUndefined();
  });
});

describe('prepared destructive test database (integration)', () => {
  let pool: Pool;

  beforeAll(() => {
    pool = createTestPgPool();
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('passes the guard after pnpm db:test:prepare', async () => {
    await expect(assertSafeDestructiveTestDatabase(pool)).resolves.toBeUndefined();
  });
});
