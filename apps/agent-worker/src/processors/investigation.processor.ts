import { Job } from 'bullmq';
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
 * In Phase 2, this delegates the entire investigation lifecycle to the
 * Google ADK InvestigationOrchestrator, which coordinates the specialist
 * agents (Mobility, Analytics, Pricing) and emits a non-stub
 * DecisionSupportTraceV2 with verifiable evidence links.
 *
 * Steps:
 *  1. Mark investigation PROCESSING.
 *  2. Delegate to InvestigationOrchestrator (PLANNING -> GATHERING_EVIDENCE -> SYNTHESIZING -> COMPLETED).
 *  3. Persist COMPLETED with result_summary.
 *
 * Error classification:
 *  - UnrecoverableError and non-retryable failures halt BullMQ retries immediately.
 *  - Retryable network failures, timeouts, and MCP 5xx errors rethrow for BullMQ backoff.
 */
export class InvestigationProcessor {
  private readonly prisma: PrismaClient;
  private readonly orchestrator: InvestigationOrchestrator;

  constructor(
    private readonly mcpClient: McpClientService,
    orchestratorOptions?: InvestigationOrchestratorOptions,
  ) {
    this.prisma = getPrismaClient();
    this.orchestrator = new InvestigationOrchestrator(
      this.mcpClient,
      orchestratorOptions,
    );
  }

  async process(job: Job<InvestigationJobPayload>): Promise<DecisionSupportTraceV2> {
    const payload = job.data;
    const { investigationId } = payload;
    const traceId = investigationId;

    console.log(
      `[InvestigationProcessor] Processing job ${job.id} [traceId: ${traceId}] attempt ${job.attemptsMade + 1}`,
    );

    // ── 1. Mark PROCESSING ──────────────────────────────────────────────────
    await this.prisma.investigation.update({
      where: { id: investigationId },
      data: { status: 'PROCESSING', started_at: new Date() },
    });

    // ── 2. Run ADK Orchestrator ─────────────────────────────────────────────
    let result: Awaited<ReturnType<InvestigationOrchestrator['execute']>>;
    try {
      const enqueuedAt = job.timestamp
        ? new Date(job.timestamp).toISOString()
        : new Date().toISOString();

      result = await this.orchestrator.execute(payload, { enqueuedAt });
    } catch (err: unknown) {
      console.error(
        `[InvestigationProcessor] [traceId: ${traceId}] Orchestration failed: ${String(err)}`,
      );
      throw err;
    }

    const { trace } = result;

    // ── 3. Persist COMPLETED ────────────────────────────────────────────────
    await this.prisma.investigation.update({
      where: { id: investigationId },
      data: {
        status: 'COMPLETED',
        result_summary: trace as unknown as object,
        completed_at: new Date(),
      },
    });

    console.log(`[InvestigationProcessor] [traceId: ${traceId}] Investigation COMPLETED`);
    return trace;
  }
}
