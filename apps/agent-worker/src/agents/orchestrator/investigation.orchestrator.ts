import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { UnrecoverableError } from 'bullmq';
import { createLogger, metrics } from '@ridemind/observability';
import {
  AgentHypothesis,
  DecisionSupportTraceV2,
  DecisionSupportTraceV2Schema,
  DEFAULT_AGENT_TIMEOUT_MS,
  EvidenceItem,
  InvestigationJobPayload,
  LlmProvider,
  MAX_AGENT_STEPS,
  MAX_AGENT_TIMEOUT_MS,
  MAX_AGENT_TOKEN_BUDGET,
  MAX_AGENT_TOKENS,
  SpecialistFinding,
  SpecialistRole,
} from '@ridemind/contracts';
import { McpClientService } from '../../services/mcp-client.service';
import { AdkMcpToolAdapter } from '../adk-mcp-tool-adapter';
import {
  AnalyticsAgent,
  MobilityAgent,
  PricingAgent,
  SpecialistConsultRequest,
  SpecialistEvidenceError,
  SpecialistRunResult,
} from '../specialists';
import { InvestigationStateMachine } from './state-machine';
import { synthesizeHypothesis } from './synthesis';
import {
  AgentBudgetExceededError,
  AgentTimeoutError,
  InvestigationOrchestratorOptions,
  InvestigationPlan,
  InvestigationState,
  OrchestrationError,
  OrchestrationResult,
  OrchestrationStep,
  SpecialistFailure,
  SpecialistRunner,
  StateTransition,
} from './types';

const DAY_MS = 86_400_000;
const DEFAULT_ANALYSIS_WINDOW_DAYS = 7;
const MAX_ANALYSIS_WINDOW_DAYS = 31;

export interface OrchestratorExecuteOptions {
  /** BullMQ job timestamp, preserved as the trace's `enqueuedAt`. */
  enqueuedAt?: string;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function resolveProvider(): LlmProvider {
  return (process.env.LLM_PROVIDER ??
    (process.env.NODE_ENV === 'test' ? 'mock' : 'gemini')) === 'mock'
    ? 'mock'
    : 'gemini';
}

function resolveAgentModel(): string {
  if (resolveProvider() === 'mock') {
    return 'mock-deterministic-v1';
  }
  return process.env.AGENT_MODEL ?? 'gemini-3.5-flash-lite';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A specialist failure that can be absorbed into a partial-evidence trace.
 * Retryable transport/timeout failures deliberately fall through so BullMQ can
 * apply its bounded retry policy.
 */
function isPartialEvidenceError(error: unknown): boolean {
  if (error instanceof UnrecoverableError) {
    return true;
  }
  if (error instanceof SpecialistEvidenceError) {
    return true;
  }
  if (error instanceof Error) {
    return (
      error.message.includes('invalid SpecialistFinding') ||
      error.message.includes('returned non-JSON output') ||
      error.message.includes('returned a finding for') ||
      error.message.includes('without evidence') ||
      error.message.includes('VALIDATION_ERROR')
    );
  }
  return false;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new AgentTimeoutError(
          `Investigation exceeded the ${timeoutMs}ms agent timeout`,
        ),
      );
    }, timeoutMs);
    timer.unref();
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function findEvidence(
  finding: SpecialistFinding | undefined,
  sourceTool: string,
): EvidenceItem | undefined {
  return finding?.evidence.find((item) => item.sourceTool === sourceTool);
}

function toFiniteNumber(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toNonNegativeInt(value: unknown, fallback: number): number {
  return Math.max(0, Math.trunc(toFiniteNumber(value, fallback)));
}

function toPositiveNumber(value: unknown, fallback: number): number {
  const parsed = toFiniteNumber(value, fallback);
  return parsed > 0 ? parsed : fallback;
}

/**
 * Coordinates the Phase 2 investigation lifecycle.
 *
 * The orchestrator is a bounded state machine, not a free-running agent loop:
 * it plans a bounded analytics window, fans out to the three ADK specialists
 * in parallel, and synthesises their evidence into a non-stub
 * `DecisionSupportTraceV2`. Every step, token and millisecond is budgeted.
 */
export class InvestigationOrchestrator {
  private readonly specialists: SpecialistRunner[];
  private readonly maxSteps: number;
  private readonly maxTokens: number;
  private readonly timeoutMs: number;
  private readonly analysisWindowDays: number;
  private readonly now: () => Date;
  private readonly provider: LlmProvider;
  private readonly agentModel: string;
  private readonly memory: InvestigationOrchestratorOptions['memory'];
  private readonly workingMemory: InvestigationOrchestratorOptions['workingMemory'];
  private readonly logger = createLogger('orchestrator');

  constructor(
    mcpClient: Pick<McpClientService, 'callTool'>,
    options: InvestigationOrchestratorOptions = {},
  ) {
    const adapter = new AdkMcpToolAdapter(mcpClient);
    const specialistOptions = { now: options.now };
    this.specialists = options.specialists ?? [
      new MobilityAgent(adapter, specialistOptions),
      new AnalyticsAgent(adapter, specialistOptions),
      new PricingAgent(adapter, specialistOptions),
    ];

    this.maxSteps = Math.min(
      options.maxSteps ?? envInt('AGENT_MAX_STEPS', MAX_AGENT_STEPS),
      MAX_AGENT_STEPS,
    );
    this.maxTokens = Math.min(
      options.maxTokens ?? envInt('AGENT_MAX_TOKENS', MAX_AGENT_TOKENS),
      MAX_AGENT_TOKEN_BUDGET,
    );
    this.timeoutMs = Math.min(
      options.timeoutMs ?? envInt('AGENT_TIMEOUT_MS', DEFAULT_AGENT_TIMEOUT_MS),
      MAX_AGENT_TIMEOUT_MS,
    );
    this.analysisWindowDays = Math.min(
      Math.max(options.analysisWindowDays ?? DEFAULT_ANALYSIS_WINDOW_DAYS, 1),
      MAX_ANALYSIS_WINDOW_DAYS,
    );
    this.now = options.now ?? (() => new Date());
    this.provider = options.provider ?? resolveProvider();
    this.agentModel =
      options.agentModel ??
      (this.provider === 'mock' ? 'mock-deterministic-v1' : resolveAgentModel());
    this.memory = options.memory;
    this.workingMemory = options.workingMemory;
  }

  /** Operational memory must never turn an investigation into a failure. */
  private async bestEffort(label: string, action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (err) {
      this.logger.warn(`${label} failed`, {
        status: 'skipped',
        error_code: 'best_effort_failure',
      });
    }
  }

  async execute(
    payload: InvestigationJobPayload,
    options: OrchestratorExecuteOptions = {},
  ): Promise<OrchestrationResult> {
    const machine = new InvestigationStateMachine(this.now);
    const steps: OrchestrationStep[] = [];
    const failures: SpecialistFailure[] = [];
    const startedAt = this.now();
    const enqueuedAt = options.enqueuedAt ?? startedAt.toISOString();
    const runId = randomUUID();
    let totalTokensUsed = 0;

    await this.bestEffort('working-memory init', () =>
      this.workingMemory
        ? this.workingMemory.init(payload.investigationId, runId)
        : Promise.resolve(),
    );

    const run = async (): Promise<{
      plan: InvestigationPlan;
      findings: SpecialistFinding[];
      hypothesis: AgentHypothesis;
    }> => {
      machine.transition('PLANNING');
      const plan = await this.runStep('planning', 'PLANNING', steps, () => ({
        value: this.buildPlan(payload),
        tokensUsed: 0,
      }));

      // Phase 3: recall scoped memories before tool use. Retrieved text is
      // untrusted evidence and is bounded before it reaches any specialist.
      const priorMemories = await this.runStep('memory_recall', 'PLANNING', steps, async () => {
        if (!this.memory) return { value: [] as string[], tokensUsed: 0 };
        try {
          const result = await this.memory.searchMemory({
            traceId: payload.investigationId,
            query:
              `taxi fare anomaly pickup ${payload.pickup_latitude},${payload.pickup_longitude} ` +
              `at ${payload.pickup_datetime}`,
            limit: 3,
            minSimilarity: 0.15,
          });
          return {
            value: result.memories
              .slice(0, 3)
              .map((memory) => `${memory.title}: ${memory.content}`.slice(0, 400)),
            tokensUsed: 0,
          };
        } catch (err) {
          this.logger.warn('memory recall failed', {
            trace_id: payload.investigationId,
            investigation_id: payload.investigationId,
            status: 'skipped',
            error_code: 'memory_recall_failed',
          });
          return { value: [] as string[], tokensUsed: 0 };
        }
      });
      plan.request.priorMemorySummaries = priorMemories;

      await this.bestEffort('working-memory plan', () =>
        this.workingMemory
          ? this.workingMemory.init(payload.investigationId, runId, {
              analysisWindow: plan.analysisWindow,
              comparisonWindow: plan.comparisonWindow,
              priorMemories: priorMemories.length,
            })
          : Promise.resolve(),
      );

      machine.transition('GATHERING_EVIDENCE');
      const results = await this.gatherEvidence(
        plan.request,
        failures,
        steps,
        (tokens) => {
          totalTokensUsed += Math.max(0, Math.trunc(tokens));
          if (totalTokensUsed > this.maxTokens) {
            throw new AgentBudgetExceededError(
              `Investigation exceeded the ${this.maxTokens} token budget ` +
                `(${totalTokensUsed} tokens used)`,
            );
          }
        },
        { investigationId: payload.investigationId, runId },
      );

      if (results.length === 0) {
        throw new OrchestrationError(
          `All specialists failed: ${failures
            .map((failure) => `${failure.role}: ${failure.message}`)
            .join('; ')}`,
        );
      }

      machine.transition('SYNTHESIZING');
      const hypothesis = await this.runStep(
        'synthesis',
        'SYNTHESIZING',
        steps,
        () => {
          const { hypothesis: synthesised } = synthesizeHypothesis({
            findings: results.map((result) => result.finding),
            failures,
            provider: this.provider,
          });
          return { value: synthesised, tokensUsed: 0 };
        },
      );

      return {
        plan,
        findings: results.map((result) => result.finding),
        hypothesis,
      };
    };

    try {
      const completed = await withTimeout(run(), this.timeoutMs);
      const completedAt = this.now();
      const trace = this.buildTrace({
        payload,
        enqueuedAt,
        startedAt,
        completedAt,
        findings: completed.findings,
        hypothesis: completed.hypothesis,
        totalTokensUsed,
        steps,
      });
      machine.transition('COMPLETED');

      await this.bestEffort('working-memory finish', () =>
        this.workingMemory
          ? this.workingMemory.finish(
              payload.investigationId,
              runId,
              'COMPLETED',
              completed.hypothesis.claim,
            )
          : Promise.resolve(),
      );

      // Phase 3 episodic candidate: curated separately before it becomes searchable.
      await this.bestEffort('episodic memory candidate', async () => {
        if (!this.memory) return;
        await this.memory.saveCandidate({
          traceId: payload.investigationId,
          memoryType: 'episodic',
          title: `Fare investigation ${payload.investigationId}`,
          content:
            `${completed.hypothesis.claim} ${completed.hypothesis.reasoning} ` +
            `Specialists: ${completed.findings
              .map((finding) => `${finding.specialist}=${finding.verdict}`)
              .join(', ')}.`,
          metadata: {
            modelVersion: trace.modelInference.modelVersion,
            datasetVersion: 'synthetic_25k.csv',
            totalTokensUsed,
            specialistCount: completed.findings.length,
          },
          sourceRef: payload.investigationId,
        });
      });

      return {
        trace,
        stateTransitions: [...machine.getTransitions()],
        steps,
        specialistFailures: failures,
      };
    } catch (err) {
      if (!machine.isTerminal) {
        machine.transition('FAILED');
      }
      await this.bestEffort('working-memory failure', () =>
        this.workingMemory
          ? this.workingMemory.finish(
              payload.investigationId,
              runId,
              'FAILED',
              errorMessage(err),
            )
          : Promise.resolve(),
      );
      throw err;
    }
  }

  private buildPlan(payload: InvestigationJobPayload): InvestigationPlan {
    const pickup = new Date(payload.pickup_datetime);
    if (Number.isNaN(pickup.getTime())) {
      throw new OrchestrationError(
        `Invalid pickup_datetime: ${payload.pickup_datetime}`,
      );
    }

    const windowMs = this.analysisWindowDays * DAY_MS;
    const analysisEnd = pickup;
    const analysisStart = new Date(analysisEnd.getTime() - windowMs);
    const comparisonEnd = analysisStart;
    const comparisonStart = new Date(comparisonEnd.getTime() - windowMs);

    const analysisWindow = {
      startDate: analysisStart.toISOString(),
      endDate: analysisEnd.toISOString(),
    };
    const comparisonWindow = {
      startDate: comparisonStart.toISOString(),
      endDate: comparisonEnd.toISOString(),
    };

    const request: SpecialistConsultRequest = {
      investigationId: payload.investigationId,
      pickup_latitude: payload.pickup_latitude,
      pickup_longitude: payload.pickup_longitude,
      dropoff_latitude: payload.dropoff_latitude,
      dropoff_longitude: payload.dropoff_longitude,
      pickup_datetime: payload.pickup_datetime,
      passenger_count: payload.passenger_count,
      analysisWindow,
      comparisonWindow,
    };

    return { request, analysisWindow, comparisonWindow };
  }

  private async gatherEvidence(
    request: SpecialistConsultRequest,
    failures: SpecialistFailure[],
    steps: OrchestrationStep[],
    onTokens: (tokens: number) => void,
    workingContext: { investigationId: string; runId: string },
  ): Promise<SpecialistRunResult[]> {
    if (steps.length + this.specialists.length > this.maxSteps) {
      throw new AgentBudgetExceededError(
        `Investigation exceeded the ${this.maxSteps} step budget before evidence gathering`,
      );
    }

    const stepRecords = this.specialists.map((specialist) =>
      this.startStep(
        `consult:${specialist.role}`,
        'GATHERING_EVIDENCE',
        steps,
      ),
    );

    const startedAt = this.specialists.map(() => performance.now());
    const settled = await Promise.allSettled(
      this.specialists.map((specialist) => specialist.consult(request)),
    );

    const results: SpecialistRunResult[] = [];
    let retryableError: unknown;

    for (let index = 0; index < settled.length; index += 1) {
      const outcome = settled[index];
      const specialist = this.specialists[index];
      const step = stepRecords[index];

      if (outcome.status === 'fulfilled') {
        this.completeStep(step, outcome.value.tokensUsed);
        const durationMs = performance.now() - startedAt[index];
        metrics.observe('rm_agent_duration_ms', durationMs, {
          agent: agentLabel(specialist.role),
        });
        this.logger.info(`${specialist.role} consultation completed`, {
          agent_name: agentLabel(specialist.role),
          duration_ms: Math.round(durationMs * 100) / 100,
          input_tokens: 0,
          output_tokens: outcome.value.tokensUsed,
          total_tokens: outcome.value.tokensUsed,
          status: 'completed',
        });
        results.push(outcome.value);
        onTokens(outcome.value.tokensUsed);
        await this.bestEffort('working-memory tool notes', async () => {
          if (!this.workingMemory) return;
          for (const run of outcome.value.toolRuns.slice(-8)) {
            await this.workingMemory.recordToolNote(
              workingContext.investigationId,
              workingContext.runId,
              `${specialist.role}:${run.toolName}`,
              `${JSON.stringify(run.args).slice(0, 200)} -> ${JSON.stringify(run.response).slice(0, 300)}`,
            );
          }
        });
        continue;
      }

      this.completeStep(step, 0);
      if (isPartialEvidenceError(outcome.reason)) {
        failures.push({
          role: specialist.role,
          message: errorMessage(outcome.reason),
        });
      } else if (retryableError === undefined) {
        retryableError = outcome.reason;
      }
    }

    if (retryableError !== undefined) {
      throw retryableError;
    }

    return results;
  }

  private async runStep<T>(
    name: string,
    state: InvestigationState,
    steps: OrchestrationStep[],
    fn: () => { value: T; tokensUsed: number } | Promise<{ value: T; tokensUsed: number }>,
  ): Promise<T> {
    const step = this.startStep(name, state, steps);
    try {
      const result = await fn();
      this.completeStep(step, result.tokensUsed);
      return result.value;
    } catch (err) {
      this.completeStep(step, 0);
      throw err;
    }
  }

  private startStep(
    name: string,
    state: InvestigationState,
    steps: OrchestrationStep[],
  ): OrchestrationStep {
    if (steps.length >= this.maxSteps) {
      throw new AgentBudgetExceededError(
        `Investigation exceeded the ${this.maxSteps} step budget`,
      );
    }

    const step: OrchestrationStep = {
      name,
      state,
      startedAt: this.now().toISOString(),
      completedAt: '',
      tokensUsed: 0,
    };
    steps.push(step);
    return step;
  }

  private completeStep(step: OrchestrationStep, tokensUsed: number): void {
    step.completedAt = this.now().toISOString();
    step.tokensUsed = Math.max(0, Math.trunc(tokensUsed));
  }

  private buildTrace(args: {
    payload: InvestigationJobPayload;
    enqueuedAt: string;
    startedAt: Date;
    completedAt: Date;
    findings: SpecialistFinding[];
    hypothesis: AgentHypothesis;
    totalTokensUsed: number;
    steps: OrchestrationStep[];
  }): DecisionSupportTraceV2 {
    const {
      payload,
      enqueuedAt,
      startedAt,
      completedAt,
      findings,
      hypothesis,
      totalTokensUsed,
      steps,
    } = args;

    const mobilityFinding = findings.find(
      (finding) => finding.specialist === 'mobility',
    );
    const pricingFinding = findings.find(
      (finding) => finding.specialist === 'pricing',
    );

    const isStub = this.provider === 'mock';
    const nearbyEvidence = findEvidence(mobilityFinding, 'get_trips_near_point');
    const estimateEvidence = findEvidence(pricingFinding, 'estimate_fare');
    const nearbyMetrics = nearbyEvidence?.extractedMetrics ?? {};
    const estimateMetrics = estimateEvidence?.extractedMetrics ?? {};

    const trace: DecisionSupportTraceV2 = {
      traceId: payload.investigationId,
      status: 'COMPLETED',
      is_stub: isStub,
      hypothesis,
      spatialContext: {
        historicalTripsWithin500m: toNonNegativeInt(
          nearbyMetrics.tripCount,
          0,
        ),
        historicalAverageFareWithin500m: toNullableNumber(
          nearbyMetrics.averageFare,
        ),
        searchRadiusMeters: toPositiveNumber(
          nearbyMetrics.searchRadiusMeters,
          500,
        ),
        is_stub: isStub,
      },
      modelInference: {
        modelVersion:
          typeof estimateMetrics.model_version === 'string'
            ? estimateMetrics.model_version
            : 'unavailable',
        baseFare: toFiniteNumber(estimateMetrics.base_fare, 0),
        confidenceScore: toFiniteNumber(
          estimateMetrics.confidence_score,
          0,
        ),
        is_stub: estimateMetrics.is_stub !== false,
      },
      timestamps: {
        enqueuedAt,
        completedAt: completedAt.toISOString(),
        durationMs: Math.max(0, completedAt.getTime() - startedAt.getTime()),
      },
      orchestration: {
        provider: this.provider,
        agentModel: this.agentModel,
        totalSteps: steps.length,
        totalTokensUsed,
        specialistFindings: findings,
      },
    };

    return DecisionSupportTraceV2Schema.parse(trace);
  }
}

const AGENT_LABELS: Record<SpecialistRole, string> = {
  mobility: 'MobilitySpecialist',
  market_analytics: 'MarketAnalyticsSpecialist',
  pricing: 'PricingSpecialist',
};

function agentLabel(role: SpecialistRole): string {
  return AGENT_LABELS[role];
}

export type { OrchestrationResult, StateTransition, SpecialistRole };
