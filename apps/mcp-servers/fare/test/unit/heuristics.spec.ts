import { loadConfig } from '../../src/config';
import { explainFareEstimate, scoreFareAnomaly } from '../../src/heuristics';
import { McpDomainError, MlGateway } from '../../src/ml-gateway';

describe('Fare MCP Unit Tests', () => {
  describe('loadConfig', () => {
    it('throws in production when MCP_AUTH_TOKEN is empty or whitespace', () => {
      expect(() =>
        loadConfig({ NODE_ENV: 'production', MCP_AUTH_TOKEN: '' }),
      ).toThrow(/MCP_AUTH_TOKEN/);

      expect(() =>
        loadConfig({ NODE_ENV: 'production', MCP_AUTH_TOKEN: '   ' }),
      ).toThrow(/MCP_AUTH_TOKEN/);

      expect(
        loadConfig({ NODE_ENV: 'production', MCP_AUTH_TOKEN: 'secret-token' }),
      ).toMatchObject({ nodeEnv: 'production', mcpAuthToken: 'secret-token' });
    });

    it('allows empty MCP_AUTH_TOKEN in development', () => {
      expect(
        loadConfig({ NODE_ENV: 'development', MCP_AUTH_TOKEN: '' }),
      ).toMatchObject({ nodeEnv: 'development', port: 3001, mlTimeoutMs: 3000 });
    });
  });

  describe('explainFareEstimate', () => {
    it('flags weekday peak hours (16:00-20:00 UTC) as positive impact', () => {
      // 2015-01-15 is a Thursday
      const res = explainFareEstimate({
        pickup_datetime: '2015-01-15T17:30:00Z',
        trip_distance_miles: 2.5,
        passenger_count: 2,
        predicted_fare: 18.5,
      });

      expect(res.is_stub).toBe(true);
      expect(res.explanation_method).toBe('stub_heuristic_factors');
      expect(res.currency).toBe('USD');
      const peakFactor = res.factors.find((f) => f.feature === 'is_peak_hour');
      expect(peakFactor).toMatchObject({ value: true, impact: 'positive' });
    });

    it('marks weekend or off-peak hours as neutral', () => {
      // 2015-01-17 is a Saturday
      const res = explainFareEstimate({
        pickup_datetime: '2015-01-17T17:30:00Z',
        trip_distance_miles: 2.5,
        passenger_count: 1,
        predicted_fare: 12.0,
      });

      const peakFactor = res.factors.find((f) => f.feature === 'is_peak_hour');
      expect(peakFactor).toMatchObject({ value: false, impact: 'neutral' });
    });
  });

  describe('scoreFareAnomaly', () => {
    it('scores normal trips as non-anomalous and flags rule violations', () => {
      const res = scoreFareAnomaly({
        trips: [
          {
            trip_id: 'normal-1',
            fare_amount: 15.0,
            trip_distance_miles: 3.0,
            pickup_datetime: '2015-01-15T12:00:00Z',
          },
          {
            trip_id: 'low-rate',
            fare_amount: 2.0,
            trip_distance_miles: 4.0,
            pickup_datetime: '2015-01-15T12:00:00Z',
          },
          {
            fare_amount: 300.0,
            trip_distance_miles: 5.0,
            pickup_datetime: '2015-01-15T12:00:00Z',
          },
        ],
      });

      expect(res.is_stub).toBe(true);
      expect(res.baseline_ref).toBe('stub_heuristic_v1');
      expect(res.results[0]).toEqual({
        trip_id: 'normal-1',
        anomaly_score: 0,
        is_anomalous: false,
        reason_codes: [],
      });
      expect(res.results[1].is_anomalous).toBe(true);
      expect(res.results[1].reason_codes).toEqual([
        'FARE_PER_MILE_LOW',
        'BELOW_BASE_MINIMUM',
      ]);
      expect(res.results[2].trip_id).toBeNull();
      expect(res.results[2].reason_codes).toEqual([
        'FARE_PER_MILE_HIGH',
        'EXTREME_FARE',
      ]);
    });
  });

  describe('MlGateway 0-distance rejection', () => {
    it('rejects identical pickup and dropoff coordinates with VALIDATION_ERROR (retryable: false)', async () => {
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
        toolError: {
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
        },
      });
    });
  });
});
