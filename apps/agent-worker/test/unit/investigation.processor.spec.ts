import {
  InvestigationProcessor,
  buildHypothesis,
} from '../../src/processors/investigation.processor';
import { McpClientService } from '../../src/services/mcp-client.service';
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

const mockMobilityResult = {
  dataset: 'synthetic_25k.csv' as const,
  unit: 'USD' as const,
  searchRadiusMeters: 500,
  tripCount: 142,
  averageFare: 17.8,
};

const mockFareResult = {
  dataset: 'synthetic_25k.csv' as const,
  model_version: 'v0.1.0-stub',
  base_fare: 18.5,
  currency: 'USD' as const,
  confidence_score: 0.85,
  is_stub: true,
  calculated_features: { trip_distance_miles: 0.52, is_peak_hour: false },
};

describe('InvestigationProcessor', () => {
  let processor: InvestigationProcessor;
  let mockMcpClient: jest.Mocked<McpClientService>;
  let mockPrismaUpdate: jest.Mock;

  beforeEach(() => {
    mockPrismaUpdate = jest.fn().mockResolvedValue({});
    (getPrismaClient as jest.Mock).mockReturnValue({
      investigation: { update: mockPrismaUpdate },
    });

    mockMcpClient = {
      getTripsNearPoint: jest.fn().mockResolvedValue(mockMobilityResult),
      estimateFare: jest.fn().mockResolvedValue(mockFareResult),
      close: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<McpClientService>;

    processor = new InvestigationProcessor(mockMcpClient);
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

    expect(trace).toEqual(
      expect.objectContaining({
        traceId: 'inv-uuid-1',
        status: 'COMPLETED',
        is_stub: true,
        hypothesis: {
          claim: expect.any(String),
          is_stub: true,
        },
        spatialContext: {
          historicalTripsWithin500m: 142,
          historicalAverageFareWithin500m: 17.8,
          searchRadiusMeters: 500,
          is_stub: false,
        },
        modelInference: {
          modelVersion: 'v0.1.0-stub',
          baseFare: 18.5,
          confidenceScore: 0.85,
          is_stub: true,
        },
        timestamps: expect.objectContaining({
          enqueuedAt: expect.any(String),
          completedAt: expect.any(String),
          durationMs: expect.any(Number),
        }),
      }),
    );
  });

  it('handles null historicalAverageFareWithin500m correctly', async () => {
    mockMcpClient.getTripsNearPoint.mockResolvedValueOnce({
      ...mockMobilityResult,
      tripCount: 0,
      averageFare: null,
    });

    const trace = await processor.process(makeJob());

    expect(trace.spatialContext.historicalAverageFareWithin500m).toBeNull();
    expect(trace.hypothesis.claim).toContain('No historical trips found');
  });

  it('rethrows retryable MCP mobility errors so BullMQ will retry', async () => {
    mockMcpClient.getTripsNearPoint.mockRejectedValueOnce(
      new Error('MCP request to mobility timed out after 1000ms'),
    );

    await expect(processor.process(makeJob())).rejects.toThrow(
      'MCP request to mobility timed out after 1000ms',
    );

    // Prisma update for COMPLETED should NOT have been called
    expect(mockPrismaUpdate).toHaveBeenCalledTimes(1);
    expect(mockPrismaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'PROCESSING' }) }),
    );
  });

  it('rethrows retryable MCP fare errors so BullMQ will retry', async () => {
    mockMcpClient.estimateFare.mockRejectedValueOnce(
      new Error('MCP Retryable error [UPSTREAM_TIMEOUT]: ML service request timed out'),
    );

    await expect(processor.process(makeJob())).rejects.toThrow(
      'MCP Retryable error [UPSTREAM_TIMEOUT]: ML service request timed out',
    );

    // Only 1 update (PROCESSING), no COMPLETED
    expect(mockPrismaUpdate).toHaveBeenCalledTimes(1);
  });

  it('propagates UnrecoverableError for non-retryable errors to halt BullMQ retries', async () => {
    mockMcpClient.estimateFare.mockRejectedValueOnce(
      new UnrecoverableError('MCP Non-retryable error [VALIDATION_ERROR]: Invalid params'),
    );

    await expect(processor.process(makeJob())).rejects.toThrow(UnrecoverableError);

    expect(mockPrismaUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('buildHypothesis', () => {
  it('returns fallback claim when historical average is null', () => {
    const claim = buildHypothesis(18.5, null);
    expect(claim).toContain('No historical trips found');
  });

  it('returns consistent claim when within 20%', () => {
    // 18.5 vs 18.0 -> diff is ~2.7% < 20%
    const claim = buildHypothesis(18.5, 18.0);
    expect(claim).toContain('consistent with historical');
  });

  it('returns significant deviation claim when diff >= 20%', () => {
    // 30.0 vs 15.0 -> diff is 100% >= 20%
    const claim = buildHypothesis(30.0, 15.0);
    expect(claim).toContain('deviates significantly');
  });
});
