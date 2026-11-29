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
    console.error('[mcp-memory] Unexpected error on idle pool client:', err);
  });

  const app = createApp(config, pool);
  const httpServer = app.listen(config.port, () => {
    console.log(
      `[mcp-memory] Listening on port ${config.port} (poolMax=${config.poolMax}, timeoutMs=${config.statementTimeoutMs})`,
    );
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[mcp-memory] Received ${signal}, draining HTTP connections...`);

    const forceTimer = setTimeout(async () => {
      httpServer.closeAllConnections();
      try {
        await pool.end();
      } catch (err) {
        console.error('[mcp-memory] Error during forced pool drain:', err);
      }
      process.exit(0);
    }, DRAIN_TIMEOUT_MS);
    forceTimer.unref();

    httpServer.close(async () => {
      clearTimeout(forceTimer);
      try {
        await pool.end();
      } catch (err) {
        console.error('[mcp-memory] Error closing pool:', err);
      }
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
