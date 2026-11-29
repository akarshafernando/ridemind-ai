import http from 'node:http';
import { AddressInfo } from 'node:net';
import { loadConfig } from '../../src/config';
import { McpDomainError, MlGateway } from '../../src/ml-gateway';

const VERSION = 'v1.0.0-synthetic25k';

function mockModelResponses() {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/predict/fare') {
        const parsed = JSON.parse(body || '{}') as { trip_distance_miles?: number };
        res.writeHead(200);
        res.end(
          JSON.stringify({
            model_version: VERSION,
            base_fare: 19.42,
            currency: 'USD',
            confidence_score: 0.7,
            is_stub: false,
            model_type: 'linear_regression',
            dataset_version: 'synthetic_25k.csv',
            calculated_features: {
              trip_distance_miles: parsed.trip_distance_miles ?? 1.5,
              is_peak_hour: false,
              pickup_hour_local: 10,
              pickup_day_of_week: 0,
              passenger_count: 1,
            },
          }),
        );
        return;
      }
      if (req.url === '/v1/models/info') {
        res.writeHead(200);
        res.end(
          JSON.stringify({
            model_name: 'fare_prediction',
            active_version: VERSION,
            model_type: 'linear_regression',
            is_stub: false,
            supported_regions: ['Manhattan, NY'],
          }),
        );
        return;
      }
      if (req.url === '/v1/explain/fare') {
        res.writeHead(200);
        res.end(
          JSON.stringify({
            model_version: VERSION,
            explanation_method: 'linear_coefficients',
            is_stub: false,
            currency: 'USD',
            predicted_fare: 19.42,
            factors: [
              {
                feature: 'trip_distance_miles',
                value: 2.5,
                impact: 'positive',
                contribution_usd: 8.2,
                description: 'Distance contributes to fare.',
              },
            ],
            limitations: ['Trained on synthetic data.'],
          }),
        );
        return;
      }
      if (req.url === '/v1/anomalies/score') {
        res.writeHead(200);
        res.end(
          JSON.stringify({
            baseline_ref: VERSION,
            model_version: VERSION,
            is_stub: false,
            currency: 'USD',
            results: [
              {
                trip_id: 'trip-1',
                anomaly_score: 0.12,
                is_anomalous: false,
                reason_codes: [],
                expected_fare: 19.42,
                ratio: 0.98,
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });
  });
  return { server, seen };
}

describe('Fare MCP config and ML gateway', () => {
  describe('loadConfig', () => {
    it('requires a token in production and allows the dev bypass', () => {
      expect(() => loadConfig({ NODE_ENV: 'production', MCP_AUTH_TOKEN: '' })).toThrow(/MCP_AUTH_TOKEN/);
      expect(loadConfig({ NODE_ENV: 'development', MCP_AUTH_TOKEN: '' })).toMatchObject({
        nodeEnv: 'development',
        port: 3001,
        mlTimeoutMs: 3000,
      });
    });
  });

  it('rejects identical pickup and dropoff coordinates before calling the ML service', async () => {
    const gateway = new MlGateway('http://localhost:8000', 500);
    await expect(
      gateway.estimateFare({
        pickup_latitude: 40.758,
        pickup_longitude: -73.9855,
        dropoff_latitude: 40.758,
        dropoff_longitude: -73.9855,
        pickup_datetime: '2015-01-15T14:00:00Z',
        passenger_count: 1,
      }),
    ).rejects.toMatchObject({
      toolError: { code: 'VALIDATION_ERROR', retryable: false, statusCode: 400 },
    });
  });

  it('uses only versioned routes and validates real model responses', async () => {
    const { server, seen } = mockModelResponses();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const gateway = new MlGateway(`http://127.0.0.1:${port}`, 1000);
    try {
      const estimate = await gateway.estimateFare({
        traceId: 'trace-1',
        pickup_latitude: 40.758,
        pickup_longitude: -73.9855,
        dropoff_latitude: 40.7829,
        dropoff_longitude: -73.9654,
        pickup_datetime: '2015-01-15T14:00:00Z',
        passenger_count: 1,
      });
      expect(estimate.model_version).toBe(VERSION);
      expect(estimate.is_stub).toBe(false);

      const info = await gateway.getModelInfo();
      expect(info.active_version).toBe(VERSION);

      const explanation = await gateway.explainFare({
        traceId: 'trace-1',
        pickup_datetime: '2015-01-15T14:00:00Z',
        trip_distance_miles: 2.5,
        passenger_count: 1,
        predicted_fare: 19.42,
      });
      expect(explanation.explanation_method).toBe('linear_coefficients');
      expect(explanation.is_stub).toBe(false);
      expect(explanation.factors[0].contribution_usd).toBe(8.2);

      const anomaly = await gateway.scoreAnomalies({
        traceId: 'trace-1',
        trips: [
          {
            trip_id: 'trip-1',
            fare_amount: 19.0,
            trip_distance_miles: 2.5,
            pickup_datetime: '2015-01-15T14:00:00Z',
          },
        ],
      });
      expect(anomaly.baseline_ref).toBe(VERSION);
      expect(anomaly.results[0].expected_fare).toBe(19.42);

      expect(seen).toEqual([
        'POST /v1/predict/fare',
        'GET /v1/models/info',
        'POST /v1/explain/fare',
        'POST /v1/anomalies/score',
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('maps malformed model responses to a non-retryable validation error', async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.writeHead(200);
      res.end(JSON.stringify({ model_version: VERSION, base_fare: 'not-a-number' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const gateway = new MlGateway(`http://127.0.0.1:${port}`, 1000);
    try {
      await expect(
        gateway.estimateFare({
          traceId: 'trace-1',
          pickup_latitude: 40.758,
          pickup_longitude: -73.9855,
          dropoff_latitude: 40.7829,
          dropoff_longitude: -73.9654,
          pickup_datetime: '2015-01-15T14:00:00Z',
          passenger_count: 1,
          trip_distance_miles: 2.5,
        }),
      ).rejects.toBeInstanceOf(McpDomainError);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
