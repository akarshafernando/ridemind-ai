import { PrismaClient } from '@prisma/client';
import { Pool, PoolConfig } from 'pg';

export * from '@prisma/client';
export * from './memory';
export * from './test-db';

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
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) {
    return new PrismaClient();
  }

  // Prisma v6 accepts PostgreSQL libpq options through the connection URL.
  // URL encoding keeps the space in `-c statement_timeout` intact.
  const timeoutMs = process.env.DB_STATEMENT_TIMEOUT_MS
    ? parseInt(process.env.DB_STATEMENT_TIMEOUT_MS, 10)
    : 3000;
  const url = new URL(rawUrl);
  url.searchParams.delete('options');
  const separator = url.toString().includes('?') ? '&' : '?';
  const datasourceUrl = `${url.toString()}${separator}options=-c%20statement_timeout=${
    Number.isFinite(timeoutMs) ? timeoutMs : 3000
  }`;

  return new PrismaClient({
    datasources: { db: { url: datasourceUrl } },
  });
}

let prismaInstance: PrismaClient | null = null;

export function getPrismaClient(): PrismaClient {
  if (!prismaInstance) {
    prismaInstance = createPrismaClient();
  }
  return prismaInstance;
}

/**
 * Removed: the old guard accepted the shared 'ridemind' dev database. Destructive
 * work must target the isolated test database instead.
 */
export async function assertSafeTestDatabase(_pool: Pool): Promise<void> {
  throw new Error(
    "assertSafeTestDatabase was removed. Use assertSafeDestructiveTestDatabase(pool) with TEST_DATABASE_URL pointing at 'ridemind_test'.",
  );
}
