import { PrismaClient } from '@prisma/client';
import { Pool, PoolConfig } from 'pg';

export * from '@prisma/client';
export * from './memory';

export interface DatabaseConfig {
  connectionString?: string;
  statementTimeoutMs?: number;
  max?: number;
  connectionTimeoutMillis?: number;
  idleTimeoutMillis?: number;
}

export function createPgPool(config?: DatabaseConfig): Pool {
  const envTimeout = process.env.DB_STATEMENT_TIMEOUT_MS
    ? parseInt(process.env.DB_STATEMENT_TIMEOUT_MS, 10)
    : 3000;
  const envMax = process.env.DB_POOL_MAX
    ? parseInt(process.env.DB_POOL_MAX, 10)
    : 5;
  const poolConfig: PoolConfig = {
    connectionString: config?.connectionString || process.env.DATABASE_URL,
    statement_timeout: config?.statementTimeoutMs ?? envTimeout,
    max: config?.max ?? envMax,
    connectionTimeoutMillis: config?.connectionTimeoutMillis ?? 2000,
    idleTimeoutMillis: config?.idleTimeoutMillis ?? 30000,
  };
  return new Pool(poolConfig);
}

export function createPrismaClient(): PrismaClient {
  return new PrismaClient();
}

let prismaInstance: PrismaClient | null = null;

export function getPrismaClient(): PrismaClient {
  if (!prismaInstance) {
    prismaInstance = createPrismaClient();
  }
  return prismaInstance;
}

/**
 * Safety guard for integration/E2E tests: aborts unless current_database()
 * is 'ridemind' and both 'trips' and 'investigations' tables exist.
 */
export async function assertSafeTestDatabase(pool: Pool): Promise<void> {
  const dbRes = await pool.query<{ current_database: string }>(
    'SELECT current_database()',
  );
  const dbName = dbRes.rows[0]?.current_database;
  if (dbName !== 'ridemind') {
    throw new Error(
      `Safety guard aborted: expected current_database() to be 'ridemind', got '${dbName ?? 'unknown'}'.`,
    );
  }

  const tablesRes = await pool.query<{
    trips_table: string | null;
    investigations_table: string | null;
  }>(
    "SELECT to_regclass('public.trips')::text AS trips_table, to_regclass('public.investigations')::text AS investigations_table",
  );
  const { trips_table, investigations_table } = tablesRes.rows[0] ?? {};
  if (!trips_table || !investigations_table) {
    throw new Error(
      `Safety guard aborted: required tables missing in 'ridemind' (trips=${trips_table ?? 'null'}, investigations=${investigations_table ?? 'null'}).`,
    );
  }
}
