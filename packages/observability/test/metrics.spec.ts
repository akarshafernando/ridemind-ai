import { isMetricsEnabled, metrics } from '../src/metrics';

describe('metrics', () => {
  const originalEnabled = process.env.METRICS_ENABLED;

  beforeEach(() => {
    metrics.reset();
    process.env.METRICS_ENABLED = 'true';
  });

  afterEach(() => {
    if (originalEnabled === undefined) delete process.env.METRICS_ENABLED;
    else process.env.METRICS_ENABLED = originalEnabled;
  });

  it('renders a counter with HELP, TYPE and bounded labels', () => {
    metrics.increment('rm_api_requests_total', {
      route: '/api/v1/investigations',
      status: '202',
    });
    metrics.increment('rm_api_requests_total', {
      route: '/api/v1/investigations',
      status: '202',
    }, 2);

    const text = metrics.render();
    expect(text).toContain(
      '# HELP rm_api_requests_total API requests by route and status.',
    );
    expect(text).toContain('# TYPE rm_api_requests_total counter');
    expect(text).toContain(
      'rm_api_requests_total{route="/api/v1/investigations",status="202"} 3',
    );
  });

  it('renders cumulative histogram buckets, sum and count', () => {
    metrics.observe('rm_api_request_duration_ms', 12, {
      route: '/api/v1/investigations',
    });
    metrics.observe('rm_api_request_duration_ms', 120, {
      route: '/api/v1/investigations',
    });

    const text = metrics.render();
    expect(text).toContain(
      'rm_api_request_duration_ms_bucket{route="/api/v1/investigations",le="5"} 0',
    );
    expect(text).toContain(
      'rm_api_request_duration_ms_bucket{route="/api/v1/investigations",le="25"} 1',
    );
    expect(text).toContain(
      'rm_api_request_duration_ms_bucket{route="/api/v1/investigations",le="+Inf"} 2',
    );
    expect(text).toContain(
      'rm_api_request_duration_ms_sum{route="/api/v1/investigations"} 132',
    );
    expect(text).toContain(
      'rm_api_request_duration_ms_count{route="/api/v1/investigations"} 2',
    );
  });

  it('does nothing when metrics are disabled', () => {
    process.env.METRICS_ENABLED = 'false';
    expect(isMetricsEnabled()).toBe(false);

    metrics.increment('rm_queue_jobs_total', { state: 'active' });
    metrics.observe('rm_queue_wait_ms', 5);

    const text = metrics.render();
    expect(text).not.toMatch(/^rm_queue_jobs_total\{/m);
    expect(text).not.toMatch(/^rm_queue_wait_ms_bucket/m);
  });

  it('rejects unknown metric names and non-finite observations', () => {
    expect(() => metrics.increment('rm_unknown_total')).toThrow(
      'Unknown counter metric',
    );
    expect(() => metrics.observe('rm_queue_wait_ms', Number.NaN)).toThrow(
      'Observation must be finite',
    );
  });

  it('escapes label values', () => {
    metrics.increment('rm_mcp_errors_total', {
      server: 'fare',
      code: 'bad"code',
    });
    expect(metrics.render()).toContain('code="bad\\"code"');
  });
});
