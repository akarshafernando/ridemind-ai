import { Job } from 'bullmq';
import { createLogger, metrics } from '@ridemind/observability';
import { getPrismaClient, PrismaClient } from '@ridemind/database';
import {
  DecisionSupportTraceV2,
  InvestigationJobPayload,
} from '@ridemind/contracts';
import { McpClientService } from '../services/mcp-client.service';
import {
  InvestigationOrchestrator,
  InvestigationOrchestratorOptions,
} from '../agents/orchestrator';

/**
 * Processes a single investigation job dequeued from BullMQ.
 *
 * The orchestrator coordinates three ADK specialists and emits a non-stub
 * `DecisionSupportTraceV2` with verifiable evidence links. Phase 3 adds
 * durable `investigation_events` (state transitions and per-step timings) so
 * the trace is auditable beyond the JSONB result summary.
 *
 * Steps:
 *  1. Mark investigation PROCESSING and append a durable event.
 *  2. Delegate to the bounded orchestrator
 *     (PLANNING -> GATHERING_EVIDENCE -> SYNTHESIZING -> COMPLETED).
 *  3. Persist state transitions, steps and COMPLETED with result_summary.
 *
 * Error classification:
 *  - UnrecoverableError and non-retryable failures halt BullMQ retries immediately.
 *  - Retryable network failures, timeouts, and MCP 5xx errors rethrow for BullMQ backoff.
 */
export class InvestigationProcessor {
  private readonly prisma: PrismaClient;
  private readonly orchestrator: InvestigationOrchestrator;
  private readonly logger = createLogger('processor');

  constructor(
    private readonly mcpClient: McpClientService,
    orchestratorOptions?: InvestigationOrchestratorOptions,
    prisma?: PrismaClient,
  ) {
    this.prisma = prisma ?? getPrismaClient();
    this.orchestrator = new InvestigationOrchestrator(
      this.mcpClient,
      orchestratorOptions,
    );
  }

  async process(job: Job<InvestigationJobPayload>): Promise<DecisionSupportTraceV2> {
    const payload = job.data;
    const { investigationId } = payload;
    const traceId = investigationId;
    const attempt = job.attemptsMade + 1;

    const jobId = job.id === undefined ? undefined : String(job.id);
    this.logger.info(`Processing job ${jobId ?? 'unknown'} attempt ${attempt}`, {
      trace_id: traceId,
      investigation_id: investigationId,
      job_id: jobId,
      status: 'started',
    });
    const enqueuedAtMs = job.timestamp ?? Date.now();
    metrics.observe('rm_queue_wait_ms', Math.max(0, Date.now() - enqueuedAtMs));
    metrics.increment('rm_queue_jobs_total', { state: 'active' });

    // ── 1. Claim PROCESSING conditionally ──────────────────────────────────
    // A sweeper may already have stamped FAILED. Never overwrite that row.
    const claim = await this.prisma.investigation.updateMany({
      where: {
        id: investigationId,
        status: { in: ['PENDING', 'PROCESSING'] },
      },
      data: { status: 'PROCESSING', started_at: new Date() },
    });
    if (claim.count === 0) {
      await this.recordEvent(investigationId, {
        eventType: 'WRITE_SKIPPED_TERMINAL_STATUS',
        state: 'PROCESSING',
        attempt,
        details: { jobId: job.id ?? null, reason: 'claim skipped: row is terminal' },
      });
    }
    await this.recordEvent(investigationId, {
      eventType: 'ATTEMPT_STARTED',
      state: 'PROCESSING',
      attempt,
      details: { jobId: job.id ?? null },
    });

    // ── 2. Run orchestrator ──────────────────────────────────────────────────
    let result: Awaited<ReturnType<InvestigationOrchestrator['execute']>>;
    try {
      const enqueuedAt = job.timestamp
        ? new Date(job.timestamp).toISOString()
        : new Date().toISOString();

      result = await this.orchestrator.execute(payload, { enqueuedAt });
    } catch (err: unknown) {
      this.logger.error('Orchestration failed', {
        trace_id: traceId,
        investigation_id: investigationId,
        job_id: jobId,
        status: 'failed',
        error_code: stableErrorCode(err),
      });
      await this.recordEvent(investigationId, {
        eventType: 'ATTEMPT_FAILED',
        state: 'FAILED',
        attempt,
        details: { reason: err instanceof Error ? err.message : String(err) },
      });
      throw err;
    }

    const { trace, stateTransitions, steps } = result;

    // ── 3. Persist durable events + COMPLETED result ────────────────────────
    try {
      await this.prisma.investigationEvent.createMany({
        data: [
          ...stateTransitions.map((transition) => ({
            investigationId,
            eventType: 'STATE_TRANSITION',
            state: transition.to,
            attempt,
            details: { from: transition.from, at: transition.at },
          })),
          ...steps.map((step) => ({
            investigationId,
            eventType: 'STEP_COMPLETED',
            state: step.state,
            stepName: step.name,
            attempt,
            details: {
              startedAt: step.startedAt,
              completedAt: step.completedAt,
              tokensUsed: step.tokensUsed,
            },
          })),
        ],
      });
    } catch (err) {
      this.logger.warn('Failed to persist investigation events', {
        trace_id: traceId,
        investigation_id: investigationId,
        job_id: jobId,
        status: 'failed',
        error_code: 'event_persistence_failed',
      });
    }

    // A sweeper may have stamped FAILED while the orchestrator was running.
    // The conditional write keeps that terminal row authoritative.
    const completed = await this.prisma.investigation.updateMany({
      where: { id: investigationId, status: 'PROCESSING' },
      data: {
        status: 'COMPLETED',
        result_summary: trace as unknown as object,
        completed_at: new Date(),
      },
    });
    if (completed.count === 0) {
      await this.recordEvent(investigationId, {
        eventType: 'LATE_COMPLETION_AFTER_TERMINAL_FAILURE',
        state: 'COMPLETED',
        attempt,
        details: { jobId: job.id ?? null, reason: 'row is terminal' },
      });
      this.logger.warn('Completion skipped: row is terminal', {
        trace_id: traceId,
        investigation_id: investigationId,
        job_id: jobId,
        status: 'skipped',
      });
      return trace;
    }

    metrics.increment('rm_queue_jobs_total', { state: 'completed' });
    this.logger.info('Investigation COMPLETED', {
      trace_id: traceId,
      investigation_id: investigationId,
      job_id: jobId,
      model_version: trace.modelInference.modelVersion,
      total_tokens: trace.orchestration?.totalTokensUsed,
      status: 'completed',
    });
    return trace;
  }

  /** Audit writes are best-effort: a logging failure must not lose a result. */
  private async recordEvent(
    investigationId: string,
    data: {
      eventType: string;
      state: string;
      stepName?: string;
      attempt: number;
      details: Record<string, unknown>;
    },
  ): Promise<void> {
    try {
      await this.prisma.investigationEvent.create({
        data: {
          investigationId,
          eventType: data.eventType,
          state: data.state,
          stepName: data.stepName,
          attempt: data.attempt,
          details: data.details as object,
        },
      });
    } catch (err) {
      this.logger.warn('Failed to persist investigation event', {
        investigation_id: investigationId,
        status: 'failed',
        error_code: 'event_persistence_failed',
      });
    }
  }
}

/** Bounded stable code for logs; the full error stays in the durable event. */
function stableErrorCode(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const bracketed = message.match(/\[([A-Z0-9_]+)\]/);
  if (bracketed) return bracketed[1].toLowerCase();
  if (message.includes('timeout')) return 'timeout';
  if (message.includes('VALIDATION_ERROR')) return 'validation_error';
  return 'orchestration_failed';
}
