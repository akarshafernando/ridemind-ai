import {
  createShutdownHandler,
  ShutdownLogger,
} from '../../src/common/shutdown/graceful-shutdown';

function makeLogger(): ShutdownLogger & {
  log: jest.Mock;
  error: jest.Mock;
} {
  return { log: jest.fn(), error: jest.fn() };
}

describe('createShutdownHandler', () => {
  it('closes the app once and exits with the drain window logged', async () => {
    const close = jest.fn().mockResolvedValue(undefined);
    const logger = makeLogger();
    const exit = jest.fn();
    const shutdown = createShutdownHandler(
      { close },
      logger,
      { timeoutMs: 20, exit },
    );

    await shutdown('SIGTERM');
    await shutdown('SIGINT');

    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('SIGTERM received; draining for at most 20ms'),
    );
  });

  it('exits when the drain window expires before close resolves', async () => {
    const close = jest.fn().mockReturnValue(new Promise(() => undefined));
    const logger = makeLogger();
    const exit = jest.fn();
    const shutdown = createShutdownHandler(
      { close },
      logger,
      { timeoutMs: 10, exit },
    );

    await shutdown('SIGTERM');

    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });
});
