import { MlClientService, MlServiceError, MlClientError } from '../../src/services/ml-client.service';

// Save and restore global fetch
const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  delete process.env.ML_SERVICE_URL;
  delete process.env.ML_TIMEOUT_MS;
});

function makeMockFetch(status: number, body: unknown): typeof fetch {
  return jest.fn().mockResolvedValue({
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response);
}

const validPayload = {
  pickup_latitude: 40.7484,
  pickup_longitude: -73.9851,
  dropoff_latitude: 40.7489,
  dropoff_longitude: -73.9855,
  pickup_datetime: '2026-11-24T10:00:00Z',
  passenger_count: 1,
  trip_distance_miles: 0.52,
};

const validResponse = {
  model_version: 'v0.1.0-stub',
  base_fare: 18.5,
  currency: 'USD',
  confidence_score: 0.85,
  is_stub: true,
  calculated_features: { trip_distance_miles: 0.52, is_peak_hour: false },
};

describe('MlClientService', () => {
  let service: MlClientService;

  beforeEach(() => {
    process.env.ML_SERVICE_URL = 'http://localhost:8000';
    process.env.ML_TIMEOUT_MS = '500';
    service = new MlClientService();
  });

  it('returns a parsed FarePredictionResponse on 200', async () => {
    global.fetch = makeMockFetch(200, validResponse);

    const result = await service.predictFare(validPayload);

    expect(result.model_version).toBe('v0.1.0-stub');
    expect(result.base_fare).toBe(18.5);
    expect(result.confidence_score).toBe(0.85);
    expect(result.is_stub).toBe(true);
  });

  it('calls the correct URL and method', async () => {
    const mockFetch = makeMockFetch(200, validResponse);
    global.fetch = mockFetch;

    await service.predictFare(validPayload);

    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:8000/predict/fare',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('throws MlServiceError on 500 response (retryable)', async () => {
    global.fetch = makeMockFetch(500, { detail: 'Internal error' });

    await expect(service.predictFare(validPayload)).rejects.toBeInstanceOf(
      MlServiceError,
    );
  });

  it('throws MlServiceError on 503 response (retryable)', async () => {
    global.fetch = makeMockFetch(503, '');

    await expect(service.predictFare(validPayload)).rejects.toBeInstanceOf(
      MlServiceError,
    );
  });

  it('throws MlClientError on 422 response (non-retryable)', async () => {
    global.fetch = makeMockFetch(422, { detail: 'validation error' });

    await expect(service.predictFare(validPayload)).rejects.toBeInstanceOf(
      MlClientError,
    );
  });

  it('throws MlServiceError when fetch itself throws (network/timeout)', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('fetch failed'));

    await expect(service.predictFare(validPayload)).rejects.toBeInstanceOf(
      MlServiceError,
    );
  });

  it('MlServiceError carries the HTTP status code', async () => {
    global.fetch = makeMockFetch(503, '');

    try {
      await service.predictFare(validPayload);
      fail('should have thrown');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(MlServiceError);
      expect((err as MlServiceError).statusCode).toBe(503);
    }
  });

  it('MlClientError carries the HTTP status code', async () => {
    global.fetch = makeMockFetch(400, '');

    try {
      await service.predictFare(validPayload);
      fail('should have thrown');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(MlClientError);
      expect((err as MlClientError).statusCode).toBe(400);
    }
  });
});
