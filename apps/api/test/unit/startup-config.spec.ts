import { validateStartupConfig, StartupConfigLogger } from '../../src/common/config/startup-config';

const HASH =
  '2119f1c8240b0d114928d35ff42dc0cf47cda1e9ec0413729e33acc979cc7d96';

function baseEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    API_KEY_HASH: HASH,
    DATABASE_URL: 'postgresql://ridemind:ridemind@localhost:5432/ridemind',
    REDIS_URL: 'redis://localhost:6379',
    ...overrides,
  };
}

describe('validateStartupConfig', () => {
  let logger: StartupConfigLogger & { warn: jest.Mock };

  beforeEach(() => {
    logger = { warn: jest.fn() };
  });

  it('accepts a complete production configuration', () => {
    expect(() => validateStartupConfig(baseEnv(), logger)).not.toThrow();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['malformed', 'not-a-sha256-digest'],
  ])('rejects a %s API_KEY_HASH in production', (_label, hash) => {
    expect(() =>
      validateStartupConfig(baseEnv({ API_KEY_HASH: hash }), logger),
    ).toThrow(/API_KEY_HASH/);
  });

  it('rejects missing database and Redis URLs in production', () => {
    expect(() =>
      validateStartupConfig(
        baseEnv({ DATABASE_URL: undefined, REDIS_URL: '' }),
        logger,
      ),
    ).toThrow(/DATABASE_URL.*REDIS_URL/);
  });

  it('only warns outside production', () => {
    expect(() =>
      validateStartupConfig(
        baseEnv({ NODE_ENV: 'development', API_KEY_HASH: '' }),
        logger,
      ),
    ).not.toThrow();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('API_KEY_HASH'),
    );
  });
});
