import 'dotenv/config';
import { loadConfig } from './config';
import { createApp } from './server';

const DRAIN_TIMEOUT_MS = 5000;

function main(): void {
  const config = loadConfig();
  const app = createApp(config);

  const httpServer = app.listen(config.port, () => {
    console.log(
      `[mcp-fare] Listening on port ${config.port} (ML_SERVICE_URL=${config.mlServiceUrl})`,
    );
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[mcp-fare] Received ${signal}, draining HTTP connections...`);

    const forceTimer = setTimeout(() => {
      console.warn('[mcp-fare] Drain timeout reached; closing idle/active connections.');
      httpServer.closeAllConnections();
      process.exit(0);
    }, DRAIN_TIMEOUT_MS);
    forceTimer.unref();

    httpServer.close(() => {
      clearTimeout(forceTimer);
      console.log('[mcp-fare] HTTP server closed cleanly.');
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
