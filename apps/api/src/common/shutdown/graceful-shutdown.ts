export interface ClosableApp {
  close(): Promise<unknown> | unknown;
}

export interface ShutdownLogger {
  log(message: string): void;
  error(message: string, error?: unknown): void;
}

export interface ShutdownOptions {
  timeoutMs?: number;
  exit?: (code: number) => void;
}

/**
 * Stop new requests via `app.close()`, wait up to the drain window for active
 * work, then exit. Lifecycle hooks (including queue and Prisma cleanup) run as
 * part of `app.close()`.
 */
export function createShutdownHandler(
  app: ClosableApp,
  logger: ShutdownLogger,
  options: ShutdownOptions = {},
): (signal: string) => Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const exit = options.exit ?? process.exit;
  let shuttingDown = false;

  return async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.log(
      `[Bootstrap] ${signal} received; draining for at most ${timeoutMs}ms`,
    );

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref();
    });

    try {
      await Promise.race([Promise.resolve(app.close()), timeout]);
    } catch (err) {
      logger.error('[Bootstrap] Error during graceful shutdown', err);
    } finally {
      if (timer) clearTimeout(timer);
      exit(0);
    }
  };
}

export function registerGracefulShutdown(
  app: ClosableApp,
  logger: ShutdownLogger,
  options: ShutdownOptions = {},
): (signal: string) => Promise<void> {
  const handler = createShutdownHandler(app, logger, options);
  process.once('SIGTERM', () => void handler('SIGTERM'));
  process.once('SIGINT', () => void handler('SIGINT'));
  return handler;
}
