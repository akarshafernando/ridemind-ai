export interface FareMcpConfig {
  port: number;
  mlServiceUrl: string;
  mlTimeoutMs: number;
  mcpAuthToken: string;
  nodeEnv: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): FareMcpConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const rawPort = env.FARE_MCP_PORT ?? env.PORT ?? '3001';
  const port = parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid FARE_MCP_PORT/PORT: "${rawPort}"`);
  }

  const mlServiceUrl = (env.ML_SERVICE_URL ?? 'http://localhost:8000').replace(/\/+$/, '');
  try {
    new URL(mlServiceUrl);
  } catch {
    throw new Error(`Invalid ML_SERVICE_URL: "${mlServiceUrl}"`);
  }

  const rawTimeout = env.ML_TIMEOUT_MS ?? '3000';
  const mlTimeoutMs = parseInt(rawTimeout, 10);
  if (!Number.isInteger(mlTimeoutMs) || mlTimeoutMs <= 0) {
    throw new Error(`Invalid ML_TIMEOUT_MS: "${rawTimeout}"`);
  }

  const mcpAuthToken = env.MCP_AUTH_TOKEN ?? '';
  if (nodeEnv === 'production' && mcpAuthToken.trim().length === 0) {
    throw new Error(
      'MCP_AUTH_TOKEN must be non-empty when NODE_ENV=production',
    );
  }

  return {
    port,
    mlServiceUrl,
    mlTimeoutMs,
    mcpAuthToken,
    nodeEnv,
  };
}
