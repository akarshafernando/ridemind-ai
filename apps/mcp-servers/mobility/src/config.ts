export interface MobilityMcpConfig {
  port: number;
  databaseUrl: string;
  statementTimeoutMs: number;
  poolMax: number;
  mcpAuthToken: string;
  nodeEnv: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): MobilityMcpConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const rawPort = env.MOBILITY_MCP_PORT ?? env.PORT ?? '3003';
  const port = parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid MOBILITY_MCP_PORT/PORT: "${rawPort}"`);
  }

  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    throw new Error('DATABASE_URL environment variable is required');
  }

  const rawTimeout = env.DB_STATEMENT_TIMEOUT_MS ?? '3000';
  const statementTimeoutMs = parseInt(rawTimeout, 10);
  if (!Number.isInteger(statementTimeoutMs) || statementTimeoutMs <= 0) {
    throw new Error(`Invalid DB_STATEMENT_TIMEOUT_MS: "${rawTimeout}"`);
  }

  const rawPoolMax = env.DB_POOL_MAX ?? '5';
  const poolMax = parseInt(rawPoolMax, 10);
  if (!Number.isInteger(poolMax) || poolMax <= 0) {
    throw new Error(`Invalid DB_POOL_MAX: "${rawPoolMax}"`);
  }

  const mcpAuthToken = env.MCP_AUTH_TOKEN ?? '';
  if (nodeEnv === 'production' && mcpAuthToken.trim().length === 0) {
    throw new Error('MCP_AUTH_TOKEN must be non-empty when NODE_ENV=production');
  }

  return {
    port,
    databaseUrl,
    statementTimeoutMs,
    poolMax,
    mcpAuthToken,
    nodeEnv,
  };
}
