import {
  AgentBudgetExceededError,
  AgentTimeoutError,
  InvestigationOrchestrator,
  InvestigationStateMachine,
  InvestigationStateError,
  OrchestrationError,
  SpecialistRunner,
  synthesizeHypothesis,
} from '../../src/agents/orchestrator';
import {
  EvidenceItem,
  InvestigationJobPayload,
  SpecialistFinding,
} from '@ridemind/contracts';

describe('InvestigationStateMachine', () => {
  it('follows the valid lifecycle PLANNING -> GATHERING_EVIDENCE -> SYNTHESIZING -> COMPLETED', () => {
    const sm = new InvestigationStateMachine(() => new Date('2026-11-28T00:00:00.000Z'));
    expect(sm.state).toBeNull();
    expect(sm.isTerminal).toBe(false);

    sm.transition('PLANNING');
    expect(sm.state).toBe('PLANNING');
    expect(sm.isTerminal).toBe(false);

    sm.transition('GATHERING_EVIDENCE');
    expect(sm.state).toBe('GATHERING_EVIDENCE');
    expect(sm.isTerminal).toBe(false);

    sm.transition('SYNTHESIZING');
    expect(sm.state).toBe('SYNTHESIZING');
    expect(sm.isTerminal).toBe(false);

    sm.transition('COMPLETED');
    expect(sm.state).toBe('COMPLETED');
    expect(sm.isTerminal).toBe(true);

    const transitions = sm.getTransitions();
    expect(transitions).toHaveLength(4);
    expect(transitions.map((t) => t.to)).toEqual([
      'PLANNING',
      'GATHERING_EVIDENCE',
      'SYNTHESIZING',
      'COMPLETED',
    ]);
  });

  it('allows transition to FAILED from any non-terminal state', () => {
    const sm1 = new InvestigationStateMachine();
    sm1.transition('PLANNING');
    sm1.transition('FAILED');
    expect(sm1.state).toBe('FAILED');
    expect(sm1.isTerminal).toBe(true);

    const sm2 = new InvestigationStateMachine();
    sm2.transition('PLANNING');
    sm2.transition('GATHERING_EVIDENCE');
    sm2.transition('FAILED');
    expect(sm2.state).toBe('FAILED');
    expect(sm2.isTerminal).toBe(true);

    const sm3 = new InvestigationStateMachine();
    sm3.transition('PLANNING');
    sm3.transition('GATHERING_EVIDENCE');
    sm3.transition('SYNTHESIZING');
    sm3.transition('FAILED');
    expect(sm3.state).toBe('FAILED');
    expect(sm3.isTerminal).toBe(true);
  });

  it('rejects invalid initial state or illegal transitions', () => {
    const sm = new InvestigationStateMachine();
    expect(() => sm.transition('GATHERING_EVIDENCE')).toThrow(InvestigationStateError);
    expect(() => sm.transition('COMPLETED')).toThrow(InvestigationStateError);

    sm.transition('PLANNING');
    expect(() => sm.transition('SYNTHESIZING')).toThrow(InvestigationStateError);
    expect(() => sm.transition('COMPLETED')).toThrow(InvestigationStateError);

    sm.transition('GATHERING_EVIDENCE');
    expect(() => sm.transition('PLANNING')).toThrow(InvestigationStateError);

    sm.transition('SYNTHESIZING');
    sm.transition('COMPLETED');
    // Cannot transition from terminal
    expect(() => sm.transition('FAILED')).toThrow(InvestigationStateError);
  });
});

describe('synthesizeHypothesis', () => {
  const sampleEvidence: EvidenceItem = {
    sourceTool: 'get_trips_near_point',
    sourceServer: 'mobility',
    timestamp: '2026-11-28T00:00:00.000Z',
    querySummary: {},
    extractedMetrics: { tripCount: 15, averageFare: 12.5 },
  };

  it('synthesizes consistent hypothesis when all specialists report NORMAL', () => {
    const findings: SpecialistFinding[] = [
      {
        specialist: 'mobility',
        verdict: 'NORMAL',
        confidence: 0.95,
        summary: 'Sufficient local trip density observed',
        evidence: [sampleEvidence],
      },
      {
        specialist: 'market_analytics',
        verdict: 'NORMAL',
        confidence: 0.9,
        summary: 'Fare matches historical 7-day median',
        evidence: [],
      },
      {
        specialist: 'pricing',
        verdict: 'NORMAL',
        confidence: 0.92,
        summary: 'Fare estimate aligns with ML baseline',
        evidence: [],
      },
    ];

    const result = synthesizeHypothesis({ findings, failures: [], provider: 'gemini' });
    expect(result.hypothesis.is_stub).toBe(false);
    expect(result.hypothesis.claim).toContain('The trip is consistent');
    expect(result.hypothesis.reasoning).toContain('Evidence came from get_trips_near_point');
  });

  it('synthesizes anomaly hypothesis when an ANOMALOUS verdict is present', () => {
    const findings: SpecialistFinding[] = [
      {
        specialist: 'mobility',
        verdict: 'ANOMALOUS',
        confidence: 0.88,
        summary: 'Severe spatial sparsity in pickup zone',
        evidence: [sampleEvidence],
      },
      {
        specialist: 'pricing',
        verdict: 'NORMAL',
        confidence: 0.9,
        summary: 'Base fare valid',
        evidence: [],
      },
    ];

    const result = synthesizeHypothesis({ findings, failures: [], provider: 'gemini' });
    expect(result.hypothesis.is_stub).toBe(false);
    expect(result.hypothesis.claim).toContain('Anomaly indicated: Severe spatial sparsity');
  });

  it('synthesizes inconclusive hypothesis when findings are INCONCLUSIVE or specialists failed', () => {
    const findings: SpecialistFinding[] = [
      {
        specialist: 'pricing',
        verdict: 'INCONCLUSIVE',
        confidence: 0.5,
        summary: 'ML inference confidence below threshold',
        evidence: [],
      },
    ];

    const result = synthesizeHypothesis({
      findings,
      failures: [{ role: 'mobility', message: 'Downstream timeout' }],
      provider: 'gemini',
    });
    expect(result.hypothesis.is_stub).toBe(false);
    expect(result.hypothesis.claim).toContain('Investigation inconclusive');
    expect(result.hypothesis.reasoning).toContain('Mobility was unavailable');
  });

  it('throws OrchestrationError when neither findings nor failures are provided', () => {
    expect(() =>
      synthesizeHypothesis({ findings: [], failures: [], provider: 'gemini' }),
    ).toThrow(
      OrchestrationError,
    );
  });
});

describe('InvestigationOrchestrator', () => {
  const samplePayload: InvestigationJobPayload = {
    investigationId: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d',
    pickup_latitude: 40.758,
    pickup_longitude: -73.9855,
    dropoff_latitude: 40.7829,
    dropoff_longitude: -73.9654,
    pickup_datetime: '2026-11-28T12:00:00.000Z',
    passenger_count: 1,
  };

  const mockMcpClient = {
    callTool: jest.fn(),
  };

  const createMockSpecialist = (
    role: 'mobility' | 'market_analytics' | 'pricing',
    finding: SpecialistFinding,
    tokensUsed = 150,
  ): SpecialistRunner => ({
    role,
    consult: jest.fn().mockResolvedValue({
      finding,
      tokensUsed,
      steps: 1,
    }),
  });

  const evidenceSpecialists = (): SpecialistRunner[] => [
    createMockSpecialist('mobility', {
      specialist: 'mobility',
      verdict: 'NORMAL',
      confidence: 0.95,
      summary: 'Normal spatial density',
      evidence: [
        {
          sourceTool: 'get_trips_near_point',
          sourceServer: 'mobility',
          timestamp: '2026-11-28T12:01:00.000Z',
          querySummary: {},
          extractedMetrics: {
            tripCount: 42,
            averageFare: 16.5,
            searchRadiusMeters: 500,
          },
        },
      ],
    }),
    createMockSpecialist('market_analytics', {
      specialist: 'market_analytics',
      verdict: 'NORMAL',
      confidence: 0.91,
      summary: 'Normal market distribution',
      evidence: [],
    }),
    createMockSpecialist('pricing', {
      specialist: 'pricing',
      verdict: 'NORMAL',
      confidence: 0.93,
      summary: 'Normal pricing bounds',
      evidence: [
        {
          sourceTool: 'estimate_fare',
          sourceServer: 'fare',
          timestamp: '2026-11-28T12:01:00.000Z',
          querySummary: {},
          extractedMetrics: {
            base_fare: 15.2,
            confidence_score: 0.92,
            model_version: 'rf-v1',
            is_stub: false,
          },
        },
      ],
    }),
  ];

  const withProvider = async (provider: string) => {
    const original = process.env.LLM_PROVIDER;
    process.env.LLM_PROVIDER = provider;
    try {
      const orchestrator = new InvestigationOrchestrator(mockMcpClient, {
        specialists: evidenceSpecialists(),
        agentModel: provider === 'mock' ? 'mock-deterministic-v1' : 'gemini-2.5-flash',
      });
      return await orchestrator.execute(samplePayload);
    } finally {
      if (original === undefined) delete process.env.LLM_PROVIDER;
      else process.env.LLM_PROVIDER = original;
    }
  };

  it('runs multi-specialist coordination to generate validated DecisionSupportTraceV2', async () => {
    const mobility = createMockSpecialist('mobility', {
      specialist: 'mobility',
      verdict: 'NORMAL',
      confidence: 0.95,
      summary: 'Normal spatial density',
      evidence: [
        {
          sourceTool: 'get_trips_near_point',
          sourceServer: 'mobility',
          timestamp: '2026-11-28T12:01:00.000Z',
          querySummary: {},
          extractedMetrics: {
            tripCount: 42,
            averageFare: 16.5,
            searchRadiusMeters: 500,
          },
        },
      ],
    });

    const analytics = createMockSpecialist('market_analytics', {
      specialist: 'market_analytics',
      verdict: 'NORMAL',
      confidence: 0.91,
      summary: 'Normal market distribution',
      evidence: [],
    });

    const pricing = createMockSpecialist('pricing', {
      specialist: 'pricing',
      verdict: 'NORMAL',
      confidence: 0.93,
      summary: 'Normal pricing bounds',
      evidence: [
        {
          sourceTool: 'estimate_fare',
          sourceServer: 'fare',
          timestamp: '2026-11-28T12:01:00.000Z',
          querySummary: {},
          extractedMetrics: {
            base_fare: 15.2,
            confidence_score: 0.92,
            model_version: 'rf-v1',
            is_stub: false,
          },
        },
      ],
    });

    const orchestrator = new InvestigationOrchestrator(mockMcpClient, {
      specialists: [mobility, analytics, pricing],
      provider: 'gemini',
      agentModel: 'gemini-2.5-flash',
    });

    const result = await orchestrator.execute(samplePayload);

    expect(result.trace.traceId).toBe(samplePayload.investigationId);
    expect(result.trace.status).toBe('COMPLETED');
    expect(result.trace.is_stub).toBe(false);
    expect(result.trace.hypothesis.is_stub).toBe(false);
    expect(result.trace.spatialContext.historicalTripsWithin500m).toBe(42);
    expect(result.trace.spatialContext.historicalAverageFareWithin500m).toBe(16.5);
    expect(result.trace.modelInference.modelVersion).toBe('rf-v1');
    expect(result.trace.modelInference.baseFare).toBe(15.2);
    expect(result.trace.orchestration?.specialistFindings).toHaveLength(3);

    // Verify state machine transitions
    expect(result.stateTransitions.map((t) => t.to)).toEqual([
      'PLANNING',
      'GATHERING_EVIDENCE',
      'SYNTHESIZING',
      'COMPLETED',
    ]);
  });

  it('marks mock-provider traces as stubs and records provider=mock', async () => {
    const result = await withProvider('mock');

    expect(result.trace.orchestration?.provider).toBe('mock');
    expect(result.trace.orchestration?.agentModel).toBe('mock-deterministic-v1');
    expect(result.trace.hypothesis.is_stub).toBe(true);
    expect(result.trace.is_stub).toBe(true);
    expect(result.trace.spatialContext.is_stub).toBe(true);
    // The trained fare model is real data even when the language model is mocked.
    expect(result.trace.modelInference.is_stub).toBe(false);
  });

  it('keeps real-provider traces non-stub and records provider=gemini', async () => {
    const result = await withProvider('gemini');

    expect(result.trace.orchestration?.provider).toBe('gemini');
    expect(result.trace.orchestration?.agentModel).toBe('gemini-2.5-flash');
    expect(result.trace.hypothesis.is_stub).toBe(false);
    expect(result.trace.is_stub).toBe(false);
    expect(result.trace.spatialContext.is_stub).toBe(false);
    expect(result.trace.modelInference.is_stub).toBe(false);
  });

  it('enforces maximum step budget guardrails', async () => {
    const mobility = createMockSpecialist('mobility', {
      specialist: 'mobility',
      verdict: 'NORMAL',
      confidence: 0.9,
      summary: 'OK',
      evidence: [],
    });

    // maxSteps = 2 will fail because planning (1) + 3 specialists (3) = 4 steps > 2
    const orchestrator = new InvestigationOrchestrator(mockMcpClient, {
      specialists: [mobility, mobility, mobility],
      maxSteps: 2,
    });

    await expect(orchestrator.execute(samplePayload)).rejects.toThrow(
      AgentBudgetExceededError,
    );
  });

  it('enforces token budget guardrails', async () => {
    const hugeTokenSpecialist = createMockSpecialist(
      'mobility',
      {
        specialist: 'mobility',
        verdict: 'NORMAL',
        confidence: 0.9,
        summary: 'OK',
        evidence: [],
      },
      20_000, // exceeds maxTokens 16,000
    );

    const orchestrator = new InvestigationOrchestrator(mockMcpClient, {
      specialists: [hugeTokenSpecialist],
      maxTokens: 16_000,
    });

    await expect(orchestrator.execute(samplePayload)).rejects.toThrow(
      AgentBudgetExceededError,
    );
  });

  it('honours a token budget above the 16k default (live-model budget)', () => {
    const orchestrator = new InvestigationOrchestrator(mockMcpClient, {
      specialists: [],
      maxTokens: 48_000,
    });

    expect(
      (orchestrator as unknown as { maxTokens: number }).maxTokens,
    ).toBe(48_000);
  });

  it('enforces execution timeout budget', async () => {
    const slowSpecialist: SpecialistRunner = {
      role: 'mobility',
      consult: jest.fn().mockImplementation(
        () => new Promise((resolve) => setTimeout(resolve, 200)),
      ),
    };

    const orchestrator = new InvestigationOrchestrator(mockMcpClient, {
      specialists: [slowSpecialist],
      timeoutMs: 50,
    });

    await expect(orchestrator.execute(samplePayload)).rejects.toThrow(
      AgentTimeoutError,
    );
  });

  it('honours a configured timeout above the 15s default (live-model budget)', () => {
    const orchestrator = new InvestigationOrchestrator(mockMcpClient, {
      specialists: [],
      timeoutMs: 45_000,
    });

    expect(
      (orchestrator as unknown as { timeoutMs: number }).timeoutMs,
    ).toBe(45_000);
  });

  it('handles partial specialist failures gracefully when error is non-retryable', async () => {
    const goodSpecialist = createMockSpecialist('mobility', {
      specialist: 'mobility',
      verdict: 'NORMAL',
      confidence: 0.9,
      summary: 'Mobility is good',
      evidence: [],
    });

    const failingSpecialist: SpecialistRunner = {
      role: 'pricing',
      consult: jest
        .fn()
        .mockRejectedValue(new Error('Specialist returned invalid SpecialistFinding')),
    };

    const orchestrator = new InvestigationOrchestrator(mockMcpClient, {
      specialists: [goodSpecialist, failingSpecialist],
    });

    const result = await orchestrator.execute(samplePayload);
    expect(result.trace.status).toBe('COMPLETED');
    expect(result.specialistFailures).toHaveLength(1);
    expect(result.specialistFailures[0].role).toBe('pricing');
    expect(result.trace.hypothesis.claim).toContain('Investigation inconclusive');
  });

  it('propagates retryable network/service errors to caller for queue backoff', async () => {
    const failingSpecialist: SpecialistRunner = {
      role: 'mobility',
      consult: jest.fn().mockRejectedValue(new Error('MCP request to mobility timed out')),
    };

    const orchestrator = new InvestigationOrchestrator(mockMcpClient, {
      specialists: [failingSpecialist],
    });

    await expect(orchestrator.execute(samplePayload)).rejects.toThrow(
      'MCP request to mobility timed out',
    );
  });
});
