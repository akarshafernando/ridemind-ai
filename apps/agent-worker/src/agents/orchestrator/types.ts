import {
  AgentHypothesis,
  DecisionSupportTraceV2,
  LlmProvider,
  SpecialistFinding,
  SpecialistRole,
} from '@ridemind/contracts';
import { SpecialistConsultRequest, SpecialistRunResult } from '../specialists';

/**
 * The five-state investigation lifecycle from the Phase 2 design (§3.2, §5.2).
 *
 * `FAILED` is terminal. Every other state has exactly one forward successor
 * plus the `FAILED` escape hatch, which is enforced by
 * `InvestigationStateMachine`.
 */
export type InvestigationState =
  | 'PLANNING'
  | 'GATHERING_EVIDENCE'
  | 'SYNTHESIZING'
  | 'COMPLETED'
  | 'FAILED';

export interface StateTransition {
  from: InvestigationState | null;
  to: InvestigationState;
  at: string;
}

export interface OrchestrationStep {
  name: string;
  state: InvestigationState;
  startedAt: string;
  completedAt: string;
  tokensUsed: number;
}

export interface SpecialistFailure {
  role: SpecialistRole;
  message: string;
}

/**
 * The orchestrator only needs the consult surface of a specialist. This keeps
 * the state machine independently testable and lets failure/timeout paths be
 * exercised without a live model.
 */
export interface SpecialistRunner {
  readonly role: SpecialistRole;
  consult(request: SpecialistConsultRequest): Promise<SpecialistRunResult>;
}

export interface InvestigationPlan {
  request: SpecialistConsultRequest;
  analysisWindow: {
    startDate: string;
    endDate: string;
  };
  comparisonWindow: {
    startDate: string;
    endDate: string;
  };
}

export interface InvestigationOrchestratorOptions {
  /** Override the three default ADK specialists (tests, partial-failure paths). */
  specialists?: SpecialistRunner[];
  /** Maximum orchestration steps. Defaults to `AGENT_MAX_STEPS` or 8. */
  maxSteps?: number;
  /** Maximum total tokens. Defaults to 16,000. */
  maxTokens?: number;
  /** Overall agent timeout. Defaults to `AGENT_TIMEOUT_MS` or 15,000ms. */
  timeoutMs?: number;
  /** Bounded analytics window size. Defaults to 7 days, capped at 31. */
  analysisWindowDays?: number;
  /** Injectable clock for deterministic traces in tests. */
  now?: () => Date;
  /** Model identifier recorded in `orchestration.agentModel`. */
  agentModel?: string;
  /** LLM provider recorded in `orchestration.provider`; defaults to LLM_PROVIDER. */
  provider?: LlmProvider;
  /** Phase 3 memory MCP client. Retrieval and candidate writes are best-effort. */
  memory?: {
    searchMemory(args: {
      traceId?: string;
      query: string;
      memoryTypes?: Array<'episodic' | 'semantic' | 'procedural'>;
      limit?: number;
      minSimilarity?: number;
    }): Promise<{ memories: Array<{ title: string; content: string; sourceRef: string | null }> }>;
    saveCandidate(args: {
      traceId?: string;
      memoryType: 'episodic' | 'semantic' | 'procedural';
      title: string;
      content: string;
      metadata?: Record<string, unknown>;
      sourceRef?: string;
    }): Promise<unknown>;
  };
  /** Phase 3 Redis working-memory recorder. Failures are logged and ignored. */
  workingMemory?: {
    init(investigationId: string, runId: string, plan?: Record<string, unknown>): Promise<void>;
    recordStep(
      investigationId: string,
      runId: string,
      stepName: string,
      tokensUsed: number,
    ): Promise<void>;
    recordToolNote(
      investigationId: string,
      runId: string,
      tool: string,
      summary: string,
    ): Promise<void>;
    finish(
      investigationId: string,
      runId: string,
      status: 'COMPLETED' | 'FAILED',
      summary?: string,
    ): Promise<void>;
  };
}

export interface OrchestrationResult {
  trace: DecisionSupportTraceV2;
  stateTransitions: readonly StateTransition[];
  steps: OrchestrationStep[];
  specialistFailures: SpecialistFailure[];
}

export interface HypothesisSynthesisInput {
  findings: SpecialistFinding[];
  failures: SpecialistFailure[];
  provider: LlmProvider;
}

export interface HypothesisSynthesisResult {
  hypothesis: AgentHypothesis;
}

export class InvestigationStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvestigationStateError';
  }
}

export class AgentBudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentBudgetExceededError';
  }
}

export class AgentTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentTimeoutError';
  }
}

export class OrchestrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrchestrationError';
  }
}
