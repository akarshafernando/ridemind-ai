import { createLogger } from '../src/logger';

describe('createLogger', () => {
  let write: jest.SpyInstance;

  beforeEach(() => {
    write = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
  });

  afterEach(() => write.mockRestore());

  it('emits one JSON line with the required base fields', () => {
    createLogger('api').info('request completed', {
      request_id: 'req-1',
      http_status: 202,
      status: 'completed',
    });

    expect(write).toHaveBeenCalledTimes(1);
    const line = write.mock.calls[0][0] as string;
    expect(line.endsWith('\n')).toBe(true);
    const entry = JSON.parse(line);
    expect(entry).toMatchObject({
      level: 'info',
      component: 'api',
      request_id: 'req-1',
      http_status: 202,
      status: 'completed',
      message: 'request completed',
    });
    expect(Number.isNaN(Date.parse(entry.ts))).toBe(false);
  });

  it('omits fields that do not apply', () => {
    createLogger('worker').debug('job started', { job_id: 'job-1' });

    const entry = JSON.parse(write.mock.calls[0][0] as string);
    expect(entry).not.toHaveProperty('request_id');
    expect(entry).not.toHaveProperty('trace_id');
    expect(entry).not.toHaveProperty('duration_ms');
    expect(entry).toEqual(
      expect.objectContaining({
        level: 'debug',
        component: 'worker',
        job_id: 'job-1',
      }),
    );
  });

  it('supports warn and error levels with bounded metadata', () => {
    const logger = createLogger('agent');
    logger.warn('tool skipped', { status: 'skipped' });
    logger.error('tool failed', { error_code: 'upstream_5xx' });

    const entries = write.mock.calls.map((call) => JSON.parse(call[0] as string));
    expect(entries.map((entry) => entry.level)).toEqual(['warn', 'error']);
    expect(entries[1].error_code).toBe('upstream_5xx');
  });
});
