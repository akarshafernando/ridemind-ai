const SHA256_HEX = /^[a-f0-9]{64}$/;

export interface StartupConfigLogger {
  warn(message: string): void;
}

/**
 * Fail fast in production on configuration that would leave the API running
 * but unusable. Development keeps the historical warning-only behaviour.
 */
export function validateStartupConfig(
  env: NodeJS.ProcessEnv = process.env,
  logger?: StartupConfigLogger,
): void {
  const problems: string[] = [];
  const apiKeyHash = env.API_KEY_HASH;

  if (!apiKeyHash || !SHA256_HEX.test(apiKeyHash)) {
    problems.push(
      'API_KEY_HASH must be a 64-character lowercase hex SHA-256 digest',
    );
  }
  if (!env.DATABASE_URL || env.DATABASE_URL.trim().length === 0) {
    problems.push('DATABASE_URL must be set');
  }
  if (!env.REDIS_URL || env.REDIS_URL.trim().length === 0) {
    problems.push('REDIS_URL must be set');
  }

  if (problems.length === 0) return;

  const message = `Invalid startup configuration: ${problems.join('; ')}`;
  if (env.NODE_ENV === 'production') {
    throw new Error(message);
  }
  logger?.warn(`WARNING: ${message}`);
}
