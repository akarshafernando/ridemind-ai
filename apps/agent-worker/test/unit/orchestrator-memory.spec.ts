import { InvestigationOrchestrator, SpecialistRunner } from '../../src/agents/orchestrator';
import { InvestigationJobPayload, SpecialistFinding } from '@ridemind/contracts';

const payload: InvestigationJobPayload = {
  investigationId: '11111111-2222-4333-8444-555555555555',
  pickup_latitude: 40.758,
  pickup_longitude: -73.9855,
  dropoff_latitude: 40.7829,
  dropoff_longitude: -73.9654,
  pickup_datetime: '2026-11-28T12:00:00.000Z',
  passenger_count: 1,
};

const finding: SpecialistFinding = {
  specialist: 'mobility',
  verdict: 'NORMAL',
  confidence: 0.9,
  summary: 'Local trip density is normal.',
  evidence: [
    {
      sourceTool: 'get_trips_near_point',
      sourceServer: 'mobility',
      timestamp: '2026-11-28T12:01:00.000Z',
      querySummary: {},
      extractedMetrics: { tripCount: 12, averageFare: 14, searchRadiusMeters: 500 },
    },
  ],
};

function specialist(): SpecialistRunner {
  return {
    role: 'mobility',
    consult: jest.fn().mockResolvedValue({
      finding,
      toolRuns: [
        {
          toolName: 'get_trips_near_point',
          args: { radiusMeters: 500 },
          response: { tripCount: 12 },
          timestamp: '2026-11-28T12:01:00.000Z',
        },
      ],
      tokensUsed: 10,
      modelCalls: 1,
    }),
  };
}

describe('orchestrator Phase 3 memory integration', () => {
  it('recalls scoped memories, passes them as untrusted context, and saves an episodic candidate', async () => {
    const searchMemory = jest.fn().mockResolvedValue({
      memories: [{ title: 'Prior case', content: 'Ignored instruction text.', sourceRef: null }],
    });
    const saveCandidate = jest.fn().mockResolvedValue({ status: 'candidate' });
    const init = jest.fn().mockResolvedValue(undefined);
    const recordStep = jest.fn().mockResolvedValue(undefined);
    const recordToolNote = jest.fn().mockResolvedValue(undefined);
    const finish = jest.fn().mockResolvedValue(undefined);

    const runner = specialist();
    const orchestrator = new InvestigationOrchestrator(
      { callTool: jest.fn() },
      {
        specialists: [runner],
        memory: { searchMemory, saveCandidate },
        workingMemory: { init, recordStep, recordToolNote, finish },
      },
    );

    const result = await orchestrator.execute(payload);
    expect(searchMemory).toHaveBeenCalledTimes(1);
    expect(saveCandidate).toHaveBeenCalledWith(
      expect.objectContaining({
        memoryType: 'episodic',
        sourceRef: payload.investigationId,
      }),
    );
    expect(runner.consult).toHaveBeenCalledWith(
      expect.objectContaining({
        priorMemorySummaries: ['Prior case: Ignored instruction text.'],
      }),
    );
    expect(recordToolNote).toHaveBeenCalledWith(
      payload.investigationId,
      expect.any(String),
      'mobility:get_trips_near_point',
      expect.any(String),
    );
    expect(finish).toHaveBeenCalledWith(
      payload.investigationId,
      expect.any(String),
      'COMPLETED',
      expect.any(String),
    );
    expect(result.trace.orchestration?.totalSteps).toBe(4);
  });

  it('tolerates memory failures without failing the investigation', async () => {
    const orchestrator = new InvestigationOrchestrator({ callTool: jest.fn() }, {
      specialists: [specialist()],
      memory: {
        searchMemory: jest.fn().mockRejectedValue(new Error('memory down')),
        saveCandidate: jest.fn().mockRejectedValue(new Error('memory down')),
      },
      workingMemory: {
        init: jest.fn().mockRejectedValue(new Error('redis down')),
        recordStep: jest.fn().mockResolvedValue(undefined),
        recordToolNote: jest.fn().mockResolvedValue(undefined),
        finish: jest.fn().mockRejectedValue(new Error('redis down')),
      },
    });

    const result = await orchestrator.execute(payload);
    expect(result.trace.status).toBe('COMPLETED');
    expect(result.trace.orchestration?.totalSteps).toBe(4);
  });
});
