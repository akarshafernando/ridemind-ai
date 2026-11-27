import 'dotenv/config';
import { createPgPool } from '@ridemind/database';
import { loadConfig } from './config';
import { createApp } from './server';

const DRAIN_TIMEOUT_MS = 5000;

function main(): void {
  const config = loadConfig();
  const pool = createPgPool({
    connectionString: config.databaseUrl,
    statementTimeoutMs: config.statementTimeoutMs,
    max: config.poolMax,
  });

  pool.on('error', (err) => {
    console.error('[mcp-mobility] Unexpected error on idle pool client:', err);
  });

  const app = createApp(config, pool);

  const httpServer = app.listen(config.port, () => {
    console.log(
      `[mcp-mobility] Listening on port ${config.port} (DATABASE_URL configured, poolMax=${config.poolMax}, timeoutMs=${config.statementTimeoutMs})`,
    );
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[mcp-mobility] Received ${signal}, draining HTTP connections...`);

    // Graceful shutdown order: httpServer.close() -> drain up to 5000ms -> pool.end()
    const forceTimer = setTimeout(async () => {
      console.warn('[mcp-mobility] Drain timeout reached; closing idle/active connections.');
      httpServer.closeAllConnections();
      try {
        await pool.end();
      } catch (err) {
        console.error('[mcp-mobility] Error during forced pool drain:', err);
      }
      process.exit(0);
    }, DRAIN_TIMEOUT_MS);
    forceTimer.unref();

    httpServer.close(async () => {
      clearTimeout(forceTimer);
      console.log('[mcp-mobility] HTTP server closed cleanly. Closing database pool...');
      try {
        await pool.end();
        console.log('[mcp-mobility] Database pool closed.');
      } catch (err) {
        console.error('[mcp-mobility] Error closing pool:', err);
      }
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
