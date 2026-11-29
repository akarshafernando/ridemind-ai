import { createHash } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { metrics } from '@ridemind/observability';
import { ApiKeyGuard } from '../src/common/guards/api-key.guard';
import { MetricsController } from '../src/metrics/metrics.controller';

const API_KEY = 'rm_dev_test_key_12345';
// Generated with: node -e "console.log(require('crypto').createHash('sha256').update('rm_dev_test_key_12345').digest('hex'))"
const API_KEY_HASH = createHash('sha256').update(API_KEY, 'utf8').digest('hex');

describe('API key boundary', () => {
  let app: INestApplication;
  let originalHash: string | undefined;
  let originalMetrics: string | undefined;

  beforeAll(async () => {
    originalHash = process.env.API_KEY_HASH;
    originalMetrics = process.env.METRICS_ENABLED;
    process.env.API_KEY_HASH = API_KEY_HASH;
    process.env.METRICS_ENABLED = 'true';

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [MetricsController],
      providers: [ApiKeyGuard],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    if (originalHash === undefined) delete process.env.API_KEY_HASH;
    else process.env.API_KEY_HASH = originalHash;
    if (originalMetrics === undefined) delete process.env.METRICS_ENABLED;
    else process.env.METRICS_ENABLED = originalMetrics;
  });

  beforeEach(() => {
    metrics.reset();
    process.env.METRICS_ENABLED = 'true';
  });

  function metricsRequest(): request.Test {
    return request(app.getHttpServer()).get('/api/v1/metrics');
  }

  it('rejects missing, empty, malformed, wrong and duplicate keys', async () => {
    await metricsRequest().expect(401);
    await metricsRequest().set('x-api-key', '').expect(401);
    await metricsRequest().set('x-api-key', 'not-a-sha256-digest').expect(401);
    await metricsRequest().set('x-api-key', 'wrong-dev-key').expect(401);
    await metricsRequest().set('x-api-key', [API_KEY, API_KEY]).expect(401);
  });

  it('accepts the shared dev key and exposes a counter sample', async () => {
    metrics.increment('rm_api_requests_total', {
      route: '/api/v1/investigations',
      status: '202',
    });

    const res = await metricsRequest().set('x-api-key', API_KEY).expect(200);

    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toContain('# HELP rm_api_requests_total');
    expect(res.text).toContain(
      'rm_api_requests_total{route="/api/v1/investigations",status="202"} 1',
    );
  });

  it('returns 404 with a valid key when metrics are disabled', async () => {
    process.env.METRICS_ENABLED = 'false';
    await metricsRequest().set('x-api-key', API_KEY).expect(404);
  });
});
