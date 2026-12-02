import { SpecialistFindingSchema } from '@ridemind/contracts';
import { AdkMcpToolAdapter } from '../../src/agents/adk-mcp-tool-adapter';
import {
  AnalyticsAgent,
  MobilityAgent,
  PricingAgent,
  SpecialistConsultRequest,
  SpecialistEvidenceError,
} from '../../src/agents/specialists';
import { assertToolAllowed, SPECIALIST_TOOL_ASSIGNMENTS } from '../../src/agents/mcp-tool-registry';
import { MockLlmClient } from '../../src/agents/testing/mock-llm-client';
import { McpClientService } from '../../src/services/mcp-client.service';

const fixedNow = () => new Date('2026-11-28T12:00:00.000Z');

const request: SpecialistConsultRequest = {
  investigationId: 'inv-specialist-1',
  pickup_latitude: 40.7484,
  pickup_longitude: -73.9851,
  dropoff_latitude: 40.7489,
  dropoff_longitude: -73.9855,
  pickup_datetime: '2026-11-24T10:00:00.000Z',
  passenger_count: 1,
  analysisWindow: {
    startDate: '2026-11-20T00:00:00.000Z',
    endDate: '2026-11-27T00:00:00.000Z',
  },
};

const toolResponses: Record<string, Record<string, unknown>> = {
  calculate_trip_distance: {
    distanceMiles: 1.2,
    distanceMeters: 1931,
    distanceType: 'straight_line_haversine',
    note: 'Straight-line geodesic distance; not road-network distance.',
  },
  get_trips_near_point: {
    dataset: 'synthetic_25k.csv',
    unit: 'USD',
    searchRadiusMeters: 500,
    tripCount: 142,
    averageFare: 17.8,
  },
  get_trip_summary: {
    dataset: 'synthetic_25k.csv',
    units: { fare: 'USD', distance: 'miles', duration: 'minutes' },
    tripCount: 500,
    avgFareUsd: 18.2,
    avgDistanceMiles: 2.1,
    avgDurationMinutes: 12,
  },
  get_fare_distribution: {
    dataset: 'synthetic_25k.csv',
    unit: 'USD',
    tripCount: 500,
    minFareUsd: 3,
    maxFareUsd: 80,
    avgFareUsd: 18.2,
    quantiles: { p10: 6, p50: 16, p90: 26, p99: 60 },
  },
  estimate_fare: {
    model_version: 'v1.0.0-synthetic25k',
    base_fare: 19.42,
    currency: 'USD',
    confidence_score: 0.71,
    is_stub: false,
    model_type: 'linear_regression',
    calculated_features: {
      trip_distance_miles: 1.2,
      is_peak_hour: false,
      pickup_hour_local: 10,
      pickup_day_of_week: 0,
      passenger_count: 1,
    },
  },
  get_model_info: {
    model_name: 'fare_prediction',
    active_version: 'v1.0.0-synthetic25k',
    model_type: 'linear_regression',
    is_stub: false,
    supported_regions: ['NYC'],
  },
  score_fare_anomaly: {
    baseline_ref: 'v1.0.0-synthetic25k',
    is_stub: false,
    currency: 'USD',
    results: [
      {
        trip_id: 'inv-specialist-1',
        anomaly_score: 0.1,
        is_anomalous: false,
        reason_codes: [],
      },
    ],
  },
};

function makeHarness(overrides: Record<string, Record<string, unknown>> = {}) {
  const callTool = jest.fn(
    async (_server: string, toolName: string) =>
      overrides[toolName] ?? toolResponses[toolName],
  );
  const adapter = new AdkMcpToolAdapter({
    callTool,
  } as unknown as Pick<McpClientService, 'callTool'>);
  return { adapter, callTool };
}

describe('Specialist tool bounds', () => {
  it('assigns each specialist only its Phase 2 tools', () => {
    expect(SPECIALIST_TOOL_ASSIGNMENTS.mobility).toEqual([
      'get_trips_near_point',
      'get_pickup_hotspots',
      'compare_area_activity',
      'calculate_trip_distance',
    ]);
    expect(SPECIALIST_TOOL_ASSIGNMENTS.market_analytics).toEqual([
      'get_trip_summary',
      'compare_time_periods',
      'get_fare_distribution',
      'get_top_pickup_areas',
      'get_trip_cohort',
    ]);
    expect(SPECIALIST_TOOL_ASSIGNMENTS.pricing).toEqual([
      'estimate_fare',
      'score_fare_anomaly',
      'explain_fare_estimate',
      'get_model_info',
    ]);
  });

  it('rejects a tool outside the specialist assignment', () => {
    expect(() => assertToolAllowed('mobility', 'estimate_fare')).toThrow(
      /not assigned to specialist 'mobility'/,
    );
    expect(() => assertToolAllowed('pricing', 'get_trips_near_point')).toThrow(
      /not assigned to specialist 'pricing'/,
    );
    expect(assertToolAllowed('pricing', 'estimate_fare')).toBe('estimate_fare');
  });
});

describe('MobilityAgent', () => {
  it('invokes only mobility tools and returns a validated finding with evidence', async () => {
    const { adapter, callTool } = makeHarness();
    const agent = new MobilityAgent(adapter, { now: fixedNow });

    const result = await agent.consult(request);

    expect(result.finding.specialist).toBe('mobility');
    expect(result.finding.verdict).toBe('NORMAL');
    expect(result.finding.confidence).toBeGreaterThan(0);
    expect(result.finding.evidence).toHaveLength(2);
    expect(result.finding.evidence.map((item) => item.sourceTool)).toEqual([
      'calculate_trip_distance',
      'get_trips_near_point',
    ]);
    expect(result.finding.evidence.every((item) => item.sourceServer === 'mobility')).toBe(true);
    expect(result.finding.evidence[0].timestamp).toBe('2026-11-28T12:00:00.000Z');
    expect(result.finding.evidence[1].querySummary).toEqual(
      expect.objectContaining({ radiusMeters: 500, includeTrips: false }),
    );
    expect(SpecialistFindingSchema.safeParse(result.finding).success).toBe(true);

    const calledServers = callTool.mock.calls.map((call) => call[0]);
    const calledTools = callTool.mock.calls.map((call) => call[1]);
    expect(new Set(calledServers)).toEqual(new Set(['mobility']));
    expect(new Set(calledTools)).toEqual(
      new Set(['calculate_trip_distance', 'get_trips_near_point']),
    );
    expect(result.toolRuns).toHaveLength(2);
  });

  it('returns INCONCLUSIVE when the pickup cluster is too sparse', async () => {
    const { adapter } = makeHarness({
      get_trips_near_point: {
        dataset: 'synthetic_25k.csv',
        unit: 'USD',
        searchRadiusMeters: 500,
        tripCount: 2,
        averageFare: null,
      },
    });
    const agent = new MobilityAgent(adapter, { now: fixedNow });

    const result = await agent.consult(request);

    expect(result.finding.verdict).toBe('INCONCLUSIVE');
    expect(result.finding.summary).toContain('too sparse');
  });
});

describe('AnalyticsAgent', () => {
  it('invokes only analytics tools and returns a validated finding with evidence', async () => {
    const { adapter, callTool } = makeHarness();
    const agent = new AnalyticsAgent(adapter, { now: fixedNow });

    const result = await agent.consult(request);

    expect(result.finding.specialist).toBe('market_analytics');
    expect(result.finding.verdict).toBe('NORMAL');
    expect(result.finding.evidence).toHaveLength(2);
    expect(result.finding.evidence.every((item) => item.sourceServer === 'analytics')).toBe(true);
    expect(result.finding.evidence.map((item) => item.sourceTool)).toEqual([
      'get_trip_summary',
      'get_fare_distribution',
    ]);
    expect(result.finding.evidence[0].extractedMetrics).toEqual(
      expect.objectContaining({ tripCount: 500, avgFareUsd: 18.2 }),
    );
    expect(SpecialistFindingSchema.safeParse(result.finding).success).toBe(true);

    expect(new Set(callTool.mock.calls.map((call) => call[0]))).toEqual(
      new Set(['analytics']),
    );
    expect(new Set(callTool.mock.calls.map((call) => call[1]))).toEqual(
      new Set(['get_trip_summary', 'get_fare_distribution']),
    );
  });

  it('returns INCONCLUSIVE when the analysis window has no trips', async () => {
    const { adapter } = makeHarness({
      get_trip_summary: {
        dataset: 'synthetic_25k.csv',
        units: { fare: 'USD', distance: 'miles', duration: 'minutes' },
        tripCount: 0,
        avgFareUsd: null,
        avgDistanceMiles: null,
        avgDurationMinutes: null,
      },
      get_fare_distribution: {
        dataset: 'synthetic_25k.csv',
        unit: 'USD',
        tripCount: 0,
        minFareUsd: null,
        maxFareUsd: null,
        avgFareUsd: null,
        quantiles: { p10: null, p50: null, p90: null, p99: null },
      },
    });
    const agent = new AnalyticsAgent(adapter, { now: fixedNow });

    const result = await agent.consult(request);

    expect(result.finding.verdict).toBe('INCONCLUSIVE');
    expect(result.finding.summary).toContain('No trips');
  });
});

describe('PricingAgent', () => {
  it('chains estimate -> model info/anomaly and returns fare evidence only', async () => {
    const { adapter, callTool } = makeHarness();
    const agent = new PricingAgent(adapter, { now: fixedNow });

    const result = await agent.consult(request);

    expect(result.finding.specialist).toBe('pricing');
    expect(result.finding.verdict).toBe('NORMAL');
    expect(result.finding.evidence).toHaveLength(3);
    expect(result.finding.evidence.every((item) => item.sourceServer === 'fare')).toBe(true);
    expect(result.finding.evidence.map((item) => item.sourceTool)).toEqual([
      'estimate_fare',
      'get_model_info',
      'score_fare_anomaly',
    ]);
    expect(result.finding.evidence[2].extractedMetrics).toEqual(
      expect.objectContaining({ anomalousCount: 0, resultCount: 1 }),
    );
    expect(SpecialistFindingSchema.safeParse(result.finding).success).toBe(true);

    expect(new Set(callTool.mock.calls.map((call) => call[0]))).toEqual(
      new Set(['fare']),
    );
    expect(new Set(callTool.mock.calls.map((call) => call[1]))).toEqual(
      new Set(['estimate_fare', 'get_model_info', 'score_fare_anomaly']),
    );
  });

  it('returns ANOMALOUS when the anomaly tool flags the trip', async () => {
    const { adapter } = makeHarness({
      score_fare_anomaly: {
        baseline_ref: 'v1.0.0-synthetic25k',
        is_stub: false,
        currency: 'USD',
        results: [
          {
            trip_id: 'inv-specialist-1',
            anomaly_score: 0.92,
            is_anomalous: true,
            reason_codes: ['FARE_PER_MILE_HIGH'],
          },
        ],
      },
    });
    const agent = new PricingAgent(adapter, { now: fixedNow });

    const result = await agent.consult(request);

    expect(result.finding.verdict).toBe('ANOMALOUS');
    expect(result.finding.summary).toContain('flagged as anomalous');
  });
});

describe('Evidence integrity', () => {
  it('rejects a model finding that cites a tool the specialist never ran', async () => {
    const { adapter } = makeHarness();
    const maliciousFactory = () =>
      new MockLlmClient({
        turns: [
          {
            toolCalls: [
              {
                name: 'calculate_trip_distance',
                args: {
                  traceId: request.investigationId,
                  pickup_latitude: request.pickup_latitude,
                  pickup_longitude: request.pickup_longitude,
                  dropoff_latitude: request.dropoff_latitude,
                  dropoff_longitude: request.dropoff_longitude,
                },
              },
            ],
          },
          {
            text: JSON.stringify({
              specialist: 'mobility',
              verdict: 'NORMAL',
              confidence: 0.9,
              summary: 'Fabricated evidence test.',
              evidence: [
                {
                  sourceTool: 'execute_sql',
                  sourceServer: 'mobility',
                  timestamp: '2026-11-28T12:00:00.000Z',
                  querySummary: {},
                  extractedMetrics: {},
                },
              ],
            }),
          },
        ],
      });

    const agent = new MobilityAgent(adapter, {
      now: fixedNow,
      modelFactory: maliciousFactory,
    });

    await expect(agent.consult(request)).rejects.toThrow(SpecialistEvidenceError);
  });

  it('rejects an invalid model finding schema', async () => {
    const { adapter } = makeHarness();
    const invalidFactory = () =>
      new MockLlmClient({
        turns: [
          {
            toolCalls: [
              {
                name: 'calculate_trip_distance',
                args: {
                  traceId: request.investigationId,
                  pickup_latitude: request.pickup_latitude,
                  pickup_longitude: request.pickup_longitude,
                  dropoff_latitude: request.dropoff_latitude,
                  dropoff_longitude: request.dropoff_longitude,
                },
              },
            ],
          },
          {
            text: JSON.stringify({
              specialist: 'mobility',
              verdict: 'MAYBE',
              confidence: 4,
              summary: '',
              evidence: [],
            }),
          },
        ],
      });

    const agent = new MobilityAgent(adapter, {
      now: fixedNow,
      modelFactory: invalidFactory,
    });

    await expect(agent.consult(request)).rejects.toThrow(/invalid SpecialistFinding/);
  });

  it('ignores partially-formed model evidence and attaches canonical evidence', async () => {
    const { adapter } = makeHarness();
    const partialEvidenceFactory = () =>
      new MockLlmClient({
        turns: [
          {
            toolCalls: [
              {
                name: 'calculate_trip_distance',
                args: {
                  traceId: request.investigationId,
                  pickup_latitude: request.pickup_latitude,
                  pickup_longitude: request.pickup_longitude,
                  dropoff_latitude: request.dropoff_latitude,
                  dropoff_longitude: request.dropoff_longitude,
                },
              },
            ],
          },
          {
            text: JSON.stringify({
              specialist: 'mobility',
              verdict: 'NORMAL',
              confidence: 0.8,
              summary: 'Nearby density is normal.',
              evidence: [{ sourceTool: 'calculate_trip_distance' }],
            }),
          },
        ],
      });

    const agent = new MobilityAgent(adapter, {
      now: fixedNow,
      modelFactory: partialEvidenceFactory,
    });

    const result = await agent.consult(request);

    expect(result.finding.evidence).toEqual([
      expect.objectContaining({
        sourceTool: 'calculate_trip_distance',
        sourceServer: 'mobility',
        timestamp: fixedNow().toISOString(),
      }),
    ]);
  });
});
