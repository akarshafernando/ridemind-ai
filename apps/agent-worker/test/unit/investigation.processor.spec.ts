import {
  InvestigationProcessor,
  buildHypothesis,
} from '../../src/processors/investigation.processor';
import { SpatialService } from '../../src/services/spatial.service';
import { MlClientService, MlServiceError, MlClientError } from '../../src/services/ml-client.service';
import { UnrecoverableError } from 'bullmq';
import { getPrismaClient } from '@ridemind/database';

// Mock the database module so we don't need a live DB
jest.mock('@ridemind/database', () => ({
  getPrismaClient: jest.fn(),
  createPgPool: jest.fn(),
}));

function makeJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    data: {
      investigationId: 'inv-uuid-1',
      pickup_latitude: 40.7484,
      pickup_longitude: -73.9851,
      dropoff_latitude: 40.7489,
      dropoff_longitude: -73.9855,
      pickup_datetime: '2026-11-24T10:00:00Z',
      passenger_count: 1,
      ...overrides,
    },
    attemptsMade: 0,
    timestamp: Date.now() - 500,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

const mockSpatialResult = {
  historicalTripsWithin500m: 142,
  historicalAverageFareWithin500m: 17.8,
  searchRadiusMeters: 500,
};

const mockMlResult = {
  model_version: 'v0.1.0-stub',
  base_fare: 18.5,
  currency: 'USD',
  confidence_score: 0.85,
  is_stub: true,
  calculated_features: { trip_distance_miles: 0.52, is_peak_hour: false },
};

describe('InvestigationProcessor', () => {
  let processor: InvestigationProcessor;
  let mockSpatialService: jest.Mocked<SpatialService>;
  let mockMlClient: jest.Mocked<MlClientService>;
  let mockPrismaUpdate: jest.Mock;

  beforeEach(() => {
    mockPrismaUpdate = jest.fn().mockResolvedValue({});
    (getPrismaClient as jest.Mock).mockReturnValue({
      investigation: { update: mockPrismaUpdate },
    });

    mockSpatialService = {
      querySpatialContext: jest.fn().mockResolvedValue(mockSpatialResult),
      close: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<SpatialService>;

    mockMlClient = {
      predictFare: jest.fn().mockResolvedValue(mockMlResult),
    } as unknown as jest.Mocked<MlClientService>;

    processor = new InvestigationProcessor(mockSpatialService, mockMlClient);
  });

  it('marks investigation PROCESSING then COMPLETED on happy path', async () => {
    const trace = await processor.process(makeJob());

    // First update: PROCESSING
    expect(mockPrismaUpdate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { id: 'inv-uuid-1' },
        data: expect.objectContaining({ status: 'PROCESSING' }),
      }),
    );

    // Second update: COMPLETED
    expect(mockPrismaUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { id: 'inv-uuid-1' },
        data: expect.objectContaining({ status: 'COMPLETED' }),
      }),
    );

    expect(trace.status).toBe('COMPLETED');
  });

  it('builds a valid DecisionSupportTrace with correct shapes', async () => {
    const trace = await processor.process(makeJob());

    expect(trace.traceId).toBe('inv-uuid-1');
    expect(trace.is_stub).toBe(true);

    // spatialContext from real ST_DWithin result — is_stub: false
    expect(trace.spatialContext.historicalTripsWithin500m).toBe(142);
    expect(trace.spatialContext.historicalAverageFareWithin500m).toBe(17.8);
    expect(trace.spatialContext.searchRadiusMeters).toBe(500);
    expect(trace.spatialContext.is_stub).toBe(false);

    // modelInference from ML stub
    expect(trace.modelInference.modelVersion).toBe('v0.1.0-stub');
    expect(trace.modelInference.baseFare).toBe(18.5);
    expect(trace.modelInference.confidenceScore).toBe(0.85);
    expect(trace.modelInference.is_stub).toBe(true);

    // timestamps shape
    expect(typeof trace.timestamps.enqueuedAt).toBe('string');
    expect(typeof trace.timestamps.completedAt).toBe('string');
    expect(trace.timestamps.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('calls SpatialService with pickup longitude then latitude', async () => {
    await processor.process(makeJob());

    expect(mockSpatialService.querySpatialContext).toHaveBeenCalledWith(
      -73.9851, // longitude first
      40.7484,  // latitude second
    );
  });

  it('calls MlClientService with Haversine-computed trip_distance_miles', async () => {
    await processor.process(makeJob());

    expect(mockMlClient.predictFare).toHaveBeenCalledWith(
      expect.objectContaining({
        pickup_latitude: 40.7484,
        pickup_longitude: -73.9851,
        dropoff_latitude: 40.7489,
        dropoff_longitude: -73.9855,
        passenger_count: 1,
        trip_distance_miles: expect.any(Number),
      }),
    );

    const callArgs = mockMlClient.predictFare.mock.calls[0][0];
    expect(callArgs.trip_distance_miles).toBeGreaterThan(0);
    expect(callArgs.trip_distance_miles).toBeLessThan(0.1); // short trip
  });

  it('writes result_summary containing the full trace JSON to DB', async () => {
    await processor.process(makeJob());

    const secondCall = mockPrismaUpdate.mock.calls[1][0];
    expect(secondCall.data.result_summary).toMatchObject({
      traceId: 'inv-uuid-1',
      status: 'COMPLETED',
    });
  });

  it('propagates spatial errors as retryable (not UnrecoverableError)', async () => {
    mockSpatialService.querySpatialContext.mockRejectedValueOnce(
      new Error('statement timeout'),
    );

    await expect(processor.process(makeJob())).rejects.toThrow('statement timeout');
  });

  it('wraps MlClientError (4xx) in UnrecoverableError to halt retries', async () => {
    mockMlClient.predictFare.mockRejectedValueOnce(
      new MlClientError(422, 'validation error'),
    );

    await expect(processor.process(makeJob())).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it('propagates MlServiceError (5xx/timeout) as retryable', async () => {
    mockMlClient.predictFare.mockRejectedValueOnce(
      new MlServiceError(503, 'service unavailable'),
    );

    await expect(processor.process(makeJob())).rejects.toBeInstanceOf(MlServiceError);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// buildHypothesis unit tests
// ──────────────────────────────────────────────────────────────────────────────
describe('buildHypothesis', () => {
  it('returns no-data message when historicalAvg is null', () => {
    expect(buildHypothesis(18.5, null)).toContain('No historical trips found');
  });

  it('returns consistent claim when fare is within 20% of historical avg', () => {
    // 18.5 vs 17.8 → ~3.9% diff → consistent
    expect(buildHypothesis(18.5, 17.8)).toContain('consistent');
  });

  it('returns deviation claim when fare differs by >20% of historical avg', () => {
    // 18.5 vs 10.0 → 85% diff → deviation
    expect(buildHypothesis(18.5, 10.0)).toContain('deviates');
  });

  it('returns consistent for exact match (0% diff)', () => {
    expect(buildHypothesis(15.0, 15.0)).toContain('consistent');
  });

  it('returns consistent at exactly 19.9% diff (boundary)', () => {
    // 19.9% < 20%: consistent
    expect(buildHypothesis(10.0, 10.0 / 1.199)).toContain('consistent');
  });

  it('returns deviation at exactly 20% diff (boundary)', () => {
    // 20% diff: deviates
    expect(buildHypothesis(12.0, 10.0)).toContain('deviates');
  });
});
