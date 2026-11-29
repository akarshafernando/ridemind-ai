import { InvestigationProcessor } from '../../src/processors/investigation.processor';
import { McpClientService } from '../../src/services/mcp-client.service';
import { UnrecoverableError } from 'bullmq';
import { getPrismaClient } from '@ridemind/database';
import { SpecialistRunner } from '../../src/agents/orchestrator';

// Mock the database module so we don't need a live DB
jest.mock('@ridemind/database', () => ({
  getPrismaClient: jest.fn(),
  createPgPool: jest.fn(),
}));

function makeJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    data: {
      investigationId: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d',
      pickup_latitude: 40.7484,
      pickup_longitude: -73.9851,
      dropoff_latitude: 40.7489,
      dropoff_longitude: -73.9855,
      pickup_datetime: '2026-11-24T10:00:00.000Z',
      passenger_count: 1,
      ...overrides,
    },
    attemptsMade: 0,
    timestamp: Date.now() - 500,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

describe('InvestigationProcessor', () => {
  let mockMcpClient: jest.Mocked<McpClientService>;
  let mockPrismaUpdate: jest.Mock;
  let mockEventCreate: jest.Mock;
  let mockEventCreateMany: jest.Mock;

  const createSpecialist = (
    role: 'mobility' | 'market_analytics' | 'pricing',
    verdict: 'NORMAL' | 'ANOMALOUS' | 'INCONCLUSIVE' = 'NORMAL',
  ): SpecialistRunner => ({
    role,
    consult: jest.fn().mockResolvedValue({
      finding: {
        specialist: role,
        verdict,
        confidence: 0.9,
        summary: `${role} finding`,
        evidence: [
          role === 'mobility'
            ? {
                sourceTool: 'get_trips_near_point',
                sourceServer: 'mobility',
                timestamp: '2026-11-24T10:00:00Z',
                querySummary: {},
                extractedMetrics: {
                  tripCount: 142,
                  averageFare: 17.8,
                  searchRadiusMeters: 500,
                },
              }
            : role === 'pricing'
            ? {
                sourceTool: 'estimate_fare',
                sourceServer: 'fare',
                timestamp: '2026-11-24T10:00:00Z',
                querySummary: {},
                extractedMetrics: {
                  base_fare: 19.42,
                  confidence_score: 0.71,
                  model_version: 'v1.0.0-synthetic25k',
                  is_stub: false,
                },
              }
            : {
                sourceTool: 'get_trip_summary',
                sourceServer: 'analytics',
                timestamp: '2026-11-24T10:00:00Z',
                querySummary: {},
                extractedMetrics: {},
              },
        ],
      },
      tokensUsed: 100,
      steps: 1,
    }),
  });

  beforeEach(() => {
    mockPrismaUpdate = jest.fn().mockResolvedValue({ count: 1 });
    mockEventCreate = jest.fn().mockResolvedValue({});
    mockEventCreateMany = jest.fn().mockResolvedValue({ count: 0 });
    (getPrismaClient as jest.Mock).mockReturnValue({
      investigation: { updateMany: mockPrismaUpdate },
      investigationEvent: { create: mockEventCreate, createMany: mockEventCreateMany },
    });

    mockMcpClient = {
      callTool: jest.fn(),
      close: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<McpClientService>;
  });

  it('marks investigation PROCESSING then COMPLETED on happy path', async () => {
    const mobility = createSpecialist('mobility');
    const analytics = createSpecialist('market_analytics');
    const pricing = createSpecialist('pricing');

    const processor = new InvestigationProcessor(mockMcpClient, {
      specialists: [mobility, analytics, pricing],
      provider: 'gemini',
      agentModel: 'gemini-2.5-flash',
    });

    const trace = await processor.process(makeJob());

    // First conditional write: PROCESSING
    expect(mockPrismaUpdate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d',
          status: { in: ['PENDING', 'PROCESSING'] },
        }),
        data: expect.objectContaining({ status: 'PROCESSING' }),
      }),
    );

    // Second conditional write: COMPLETED
    expect(mockPrismaUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          id: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d',
          status: 'PROCESSING',
        },
        data: expect.objectContaining({ status: 'COMPLETED' }),
      }),
    );

    expect(trace.status).toBe('COMPLETED');
    expect(trace.is_stub).toBe(false);
    expect(trace.hypothesis.is_stub).toBe(false);
    expect(trace.spatialContext.historicalTripsWithin500m).toBe(142);
    expect(trace.spatialContext.historicalAverageFareWithin500m).toBe(17.8);
    expect(trace.modelInference.modelVersion).toBe('v1.0.0-synthetic25k');
    expect(trace.modelInference.baseFare).toBe(19.42);
    expect(trace.orchestration?.specialistFindings).toHaveLength(3);

    // Phase 3: durable events for the attempt, state transitions and steps.
    expect(mockEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ eventType: 'ATTEMPT_STARTED' }) }),
    );
    const persisted = mockEventCreateMany.mock.calls[0][0].data as Array<{
      eventType: string;
      state: string;
    }>;
    expect(persisted.some((event) => event.eventType === 'STATE_TRANSITION')).toBe(true);
    expect(persisted.some((event) => event.eventType === 'STEP_COMPLETED')).toBe(true);
  });

  it('rethrows retryable MCP / specialist errors so BullMQ will retry', async () => {
    const failingMobility: SpecialistRunner = {
      role: 'mobility',
      consult: jest
        .fn()
        .mockRejectedValue(new Error('MCP request to mobility timed out after 1000ms')),
    };

    const processor = new InvestigationProcessor(mockMcpClient, {
      specialists: [failingMobility],
    });

    await expect(processor.process(makeJob())).rejects.toThrow(
      'MCP request to mobility timed out after 1000ms',
    );

    // Prisma update for COMPLETED should NOT have been called
    expect(mockPrismaUpdate).toHaveBeenCalledTimes(1);
    expect(mockPrismaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PROCESSING' }),
      }),
    );
  });

  it('propagates UnrecoverableError for non-retryable errors to halt BullMQ retries', async () => {
    const failingPricing: SpecialistRunner = {
      role: 'pricing',
      consult: jest
        .fn()
        .mockRejectedValue(
          new UnrecoverableError('MCP Non-retryable error [VALIDATION_ERROR]: Invalid params'),
        ),
    };

    // When all specialists fail or unrecoverable error occurs without findings:
    const processor = new InvestigationProcessor(mockMcpClient, {
      specialists: [failingPricing],
    });

    await expect(processor.process(makeJob())).rejects.toThrow();

    expect(mockPrismaUpdate).toHaveBeenCalledTimes(1);
  });

  it('records a late completion instead of overwriting a terminal row', async () => {
    mockPrismaUpdate
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const processor = new InvestigationProcessor(mockMcpClient, {
        specialists: [
          createSpecialist('mobility'),
          createSpecialist('market_analytics'),
          createSpecialist('pricing'),
        ],
      });

      await processor.process(makeJob());

      expect(mockEventCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventType: 'LATE_COMPLETION_AFTER_TERMINAL_FAILURE',
          }),
        }),
      );
    } finally {
      warn.mockRestore();
    }
  });
});
