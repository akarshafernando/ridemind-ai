import {
  DecisionSupportTraceSchema,
  DecisionSupportTraceV2Schema,
  EvidenceItemSchema,
  MAX_AGENT_STEPS,
  MAX_AGENT_TOKEN_BUDGET,
  MAX_AGENT_TOKENS,
  SpecialistFindingSchema,
} from '../src';

const evidence = {
  sourceTool: 'get_trips_near_point',
  sourceServer: 'mobility' as const,
  timestamp: '2026-11-28T10:00:00.000Z',
  querySummary: { latitude: 40.7484, longitude: -73.9851, radiusMeters: 500 },
  extractedMetrics: { tripCount: 142, averageFare: 17.8 },
};

const finding = {
  specialist: 'mobility' as const,
  verdict: 'NORMAL' as const,
  confidence: 0.82,
  summary: 'Pickup density is consistent with the surrounding 500m cluster.',
  evidence: [evidence],
};

const baseTrace = {
  traceId: 'inv-1',
  status: 'COMPLETED' as const,
  is_stub: true,
  hypothesis: {
    claim: 'Fare is consistent with the local baseline.',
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
  timestamps: {
    enqueuedAt: '2026-11-28T10:00:00.000Z',
    completedAt: '2026-11-28T10:00:01.000Z',
    durationMs: 1000,
  },
};

describe('EvidenceItemSchema', () => {
  it('accepts a traceable tool run with a bounded server enum', () => {
    expect(EvidenceItemSchema.parse(evidence)).toEqual(evidence);
  });

  it('rejects unknown source servers', () => {
    expect(
      EvidenceItemSchema.safeParse({ ...evidence, sourceServer: 'memory' }).success,
    ).toBe(false);
  });

  it('rejects non-ISO timestamps and empty tool names', () => {
    expect(
      EvidenceItemSchema.safeParse({ ...evidence, timestamp: 'yesterday' }).success,
    ).toBe(false);
    expect(
      EvidenceItemSchema.safeParse({ ...evidence, sourceTool: '' }).success,
    ).toBe(false);
  });
});

describe('SpecialistFindingSchema', () => {
  it('accepts all three specialist roles and verdicts', () => {
    for (const specialist of ['mobility', 'market_analytics', 'pricing'] as const) {
      for (const verdict of ['NORMAL', 'ANOMALOUS', 'INCONCLUSIVE'] as const) {
        expect(
          SpecialistFindingSchema.safeParse({ ...finding, specialist, verdict }).success,
        ).toBe(true);
      }
    }
  });

  it('rejects confidence outside 0..1', () => {
    expect(
      SpecialistFindingSchema.safeParse({ ...finding, confidence: 1.01 }).success,
    ).toBe(false);
    expect(
      SpecialistFindingSchema.safeParse({ ...finding, confidence: -0.01 }).success,
    ).toBe(false);
  });

  it('rejects a finding without a summary or with malformed evidence', () => {
    expect(
      SpecialistFindingSchema.safeParse({ ...finding, summary: '' }).success,
    ).toBe(false);
    expect(
      SpecialistFindingSchema.safeParse({
        ...finding,
        evidence: [{ ...evidence, extractedMetrics: 'not-an-object' }],
      }).success,
    ).toBe(false);
  });
});

describe('DecisionSupportTraceV2Schema', () => {
  it('accepts a Phase 2 trace with reasoning and orchestration metadata', () => {
    const trace = {
      ...baseTrace,
      hypothesis: {
        claim: 'Fare is consistent with the local baseline.',
        reasoning:
          'Mobility found a dense cluster, analytics found a matching median and pricing reported a normal anomaly score.',
        is_stub: false,
      },
      orchestration: {
        provider: 'mock',
        agentModel: 'mock-deterministic-v1',
        totalSteps: 5,
        totalTokensUsed: 1200,
        specialistFindings: [finding],
      },
    };

    const parsed = DecisionSupportTraceV2Schema.parse(trace);
    expect(parsed.hypothesis.is_stub).toBe(false);
    expect(parsed.orchestration?.specialistFindings).toHaveLength(1);
  });

  it('requires reasoning for V2 hypotheses', () => {
    const trace = {
      ...baseTrace,
      hypothesis: { claim: 'Claim', is_stub: false },
    };
    expect(DecisionSupportTraceV2Schema.safeParse(trace).success).toBe(false);
  });

  it('still accepts a legacy Phase 1 trace through the base schema', () => {
    expect(DecisionSupportTraceSchema.safeParse(baseTrace).success).toBe(true);
    // Legacy traces have no reasoning, so they are not V2 traces.
    expect(DecisionSupportTraceV2Schema.safeParse(baseTrace).success).toBe(false);
  });

  it('enforces the max-step and max-token budgets', () => {
    const trace = {
      ...baseTrace,
      hypothesis: { claim: 'Claim', reasoning: 'Reason', is_stub: false },
      orchestration: {
        provider: 'mock',
        agentModel: 'mock',
        totalSteps: MAX_AGENT_STEPS + 1,
        totalTokensUsed: 1,
        specialistFindings: [],
      },
    };
    expect(DecisionSupportTraceV2Schema.safeParse(trace).success).toBe(false);

    trace.orchestration.totalSteps = MAX_AGENT_STEPS;
    // Above the mock default but still within the configurable ceiling.
    trace.orchestration.totalTokensUsed = MAX_AGENT_TOKENS + 1;
    expect(DecisionSupportTraceV2Schema.safeParse(trace).success).toBe(true);

    trace.orchestration.totalTokensUsed = MAX_AGENT_TOKEN_BUDGET + 1;
    expect(DecisionSupportTraceV2Schema.safeParse(trace).success).toBe(false);
  });
});
