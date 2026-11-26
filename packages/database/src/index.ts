import { PrismaClient } from '@prisma/client';
import { Pool, PoolConfig } from 'pg';

export * from '@prisma/client';

export interface DatabaseConfig {
  connectionString?: string;
  statementTimeoutMs?: number;
}

export function createPgPool(config?: DatabaseConfig): Pool {
  const envTimeout = process.env.DB_STATEMENT_TIMEOUT_MS
    ? parseInt(process.env.DB_STATEMENT_TIMEOUT_MS, 10)
    : 3000;
  const poolConfig: PoolConfig = {
    connectionString: config?.connectionString || process.env.DATABASE_URL,
    statement_timeout: config?.statementTimeoutMs ?? envTimeout,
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
