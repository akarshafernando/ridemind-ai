import { Job, Queue } from 'bullmq';
import { PrismaClient } from '@ridemind/database';
import {
  DecisionSupportTraceV2Schema,
  InvestigationJobPayload,
  getInvestigationQueueOptions,
  investigationJobPayloadSchema,
} from '@ridemind/contracts';
import { stampTerminalFailure } from '../common/terminal-status';
import { metrics } from '@ridemind/observability';

export interface SweepSummary {
  scannedPending: number;
  scannedProcessing: number;
  recovered: number;
  healed: number;
  failed: number;
  skipped: number;
}

export interface SweeperConfig {
  enabled: boolean;
  intervalMs: number;
  pendingAfterMs: number;
  processingAfterMs: number;
  scanLimit: number;
  maxRecoveries: number;
  tickTimeoutMs: number;
  queueOpTimeoutMs: number;
  queueOpRetryDelayMs: number;
}

type InvestigationJob = Job<InvestigationJobPayload, unknown, string>;

interface ScannedRow {
  id: string;
  status: 'PENDING' | 'PROCESSING';
  request_payload: unknown;
  started_at: Date | null;
  created_at: Date;
  sweeper_recovery_count: number;
}

type JobObservation =
  | { kind: 'missing' }
  | { kind: 'lookup-failed'; error: string }
  | { kind: 'completed'; job: InvestigationJob }
  | { kind: 'terminal-failed'; job: InvestigationJob }
  | { kind: 'stalled-active'; job: InvestigationJob }
  | { kind: 'skip'; detail: string };

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw.toLowerCase() === 'true';
}

export function loadSweeperConfig(): SweeperConfig {
  return {
    enabled: envBool('SWEEPER_ENABLED', true),
    intervalMs: envInt('SWEEPER_INTERVAL_MS', 30_000),
    pendingAfterMs: envInt('SWEEPER_PENDING_AFTER_MS', 60_000),
    processingAfterMs: envInt('SWEEPER_PROCESSING_AFTER_MS', 300_000),
    scanLimit: envInt('SWEEPER_SCAN_LIMIT', 200),
    maxRecoveries: envInt('SWEEPER_MAX_RECOVERIES', 3),
    tickTimeoutMs: envInt('SWEEPER_TICK_TIMEOUT_MS', 5_000),
    queueOpTimeoutMs: envInt('SWEEPER_QUEUE_OP_TIMEOUT_MS', 2_000),
    queueOpRetryDelayMs: envInt('SWEEPER_QUEUE_OP_RETRY_DELAY_MS', 200),
  };
}

/** Startup guard: a PROCESSING row must not be declared stale mid-run. */
export function validateSweeperTiming(): void {
  const processingAfter = envInt('SWEEPER_PROCESSING_AFTER_MS', 300_000);
  const agent = envInt('AGENT_TIMEOUT_MS', 15_000);
  const mcp = envInt('MCP_TIMEOUT_MS', 5_000);
  const ml = envInt('ML_TIMEOUT_MS', 3_000);
  const minimum = 3 * (agent + mcp + ml);
  if (processingAfter < minimum) {
    throw new Error(
      `SWEEPER_PROCESSING_AFTER_MS (${processingAfter}) must be at least 3 × (AGENT_TIMEOUT_MS + MCP_TIMEOUT_MS + ML_TIMEOUT_MS) = ${minimum}.`,
    );
  }
}

function emptySummary(): SweepSummary {
  return {
    scannedPending: 0,
    scannedProcessing: 0,
    recovered: 0,
    healed: 0,
    failed: 0,
    skipped: 0,
  };
}

async function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${ms}ms`)),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isRetryableQueueError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /timeout|ECONNRESET|ECONNREFUSED|connection|redis|unavailable|transient/i.test(
    message,
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function asDate(value: unknown, fallback: Date): Date {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value);
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return fallback;
}

/**
 * Worker-owned recovery for investigations whose DB row and BullMQ job state
 * diverged (crash between insert and enqueue, missed terminal event, stalled
 * lock, or shutdown during an active job).
 */
export class InvestigationSweeper {
  private readonly config: SweeperConfig;
  private running = false;
  private readonly seenEvents = new Set<string>();

  constructor(
    private readonly queue: Queue<InvestigationJobPayload, unknown, string>,
    private readonly prisma: PrismaClient,
    config: SweeperConfig = loadSweeperConfig(),
  ) {
    this.config = config;
  }

  async sweep(now: Date = new Date()): Promise<SweepSummary> {
    if (this.running) return emptySummary();
    this.running = true;
    try {
      return await withTimeout(
        this.runSweep(now),
        this.config.tickTimeoutMs,
        'sweeper tick',
      );
    } catch (err) {
      console.error(`[Sweeper] Tick failed: ${String(err)}`);
      return emptySummary();
    } finally {
      this.running = false;
    }
  }

  private async runSweep(now: Date): Promise<SweepSummary> {
    this.seenEvents.clear();
    const summary = emptySummary();
    const pendingThreshold = new Date(now.getTime() - this.config.pendingAfterMs);
    const processingThreshold = new Date(
      now.getTime() - this.config.processingAfterMs,
    );

    const [pending, processing] = await Promise.all([
      this.prisma.investigation.findMany({
        where: {
          status: 'PENDING',
          created_at: { lte: pendingThreshold },
        },
        orderBy: { created_at: 'asc' },
        take: this.config.scanLimit,
        select: {
          id: true,
          status: true,
          request_payload: true,
          started_at: true,
          created_at: true,
          sweeper_recovery_count: true,
        },
      }),
      this.prisma.investigation.findMany({
        where: {
          status: 'PROCESSING',
          started_at: { lte: processingThreshold },
        },
        orderBy: { started_at: 'asc' },
        take: this.config.scanLimit,
        select: {
          id: true,
          status: true,
          request_payload: true,
          started_at: true,
          created_at: true,
          sweeper_recovery_count: true,
        },
      }),
    ]);

    summary.scannedPending = pending.length;
    summary.scannedProcessing = processing.length;

    for (const row of pending as unknown as ScannedRow[]) {
      await this.handlePending(row, now, summary);
    }
    for (const row of processing as unknown as ScannedRow[]) {
      await this.handleProcessing(row, now, summary);
    }
    return summary;
  }

  private async queueCall<T>(operation: () => Promise<T>, label: string): Promise<T> {
    const attempt = async (): Promise<T> =>
      withTimeout(operation(), this.config.queueOpTimeoutMs, label);
    try {
      return await attempt();
    } catch (err) {
      if (!isRetryableQueueError(err)) throw err;
      await delay(this.config.queueOpRetryDelayMs);
      return attempt();
    }
  }

  private async observe(
    row: ScannedRow,
    now: Date,
  ): Promise<JobObservation> {
    try {
      const job = await this.queueCall(
        () => this.queue.getJob(row.id),
        `queue.getJob(${row.id})`,
      );
      if (!job) return { kind: 'missing' };

      const state = await this.queueCall(
        () => job.getState(),
        `job.getState(${row.id})`,
      );

      if (state === 'completed') {
        return { kind: 'completed', job };
      }

      if (state === 'failed') {
        // BullMQ moves retryable failures back to delayed/waiting. A job that is
        // still in `failed` with a finishedOn timestamp is terminal, regardless
        // of attemptsMade or the text of failedReason.
        const terminal = job.finishedOn != null;
        return terminal
          ? { kind: 'terminal-failed', job }
          : { kind: 'skip', detail: 'retry-pending' };
      }

      if (state === 'active') {
        const processedAt = typeof job.processedOn === 'number' ? job.processedOn : null;
        const startedAt = row.started_at?.getTime() ?? null;
        const threshold = now.getTime() - this.config.processingAfterMs;
        if (processedAt !== null && startedAt !== null && processedAt <= threshold && startedAt <= threshold) {
          return { kind: 'stalled-active', job };
        }
      }

      return { kind: 'skip', detail: state };
    } catch (err) {
      return {
        kind: 'lookup-failed',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async handlePending(
    row: ScannedRow,
    now: Date,
    summary: SweepSummary,
  ): Promise<void> {
    const payload = investigationJobPayloadSchema.safeParse(row.request_payload);
    if (!payload.success) {
      await this.terminal(row, 'STALE_PENDING_INVALID_REQUEST', summary, {
        validationError: payload.error.message.slice(0, 500),
      });
      return;
    }

    const observed = await this.observe(row, now);
    switch (observed.kind) {
      case 'missing':
        await this.recover(row, payload.data, summary);
        return;

      case 'lookup-failed':
        await this.event(row.id, 'SWEEPER_QUEUE_LOOKUP_FAILED', row.status, 1, {
          reason: observed.error,
          source: 'sweeper',
        });
        summary.skipped += 1;
        return;

      case 'completed':
        await this.heal(row, observed.job, now, summary);
        return;

      case 'terminal-failed':
        await this.terminal(row, 'TERMINAL_JOB_FAILURE_NOT_STAMPED', summary, {
          jobFailedReason: observed.job.failedReason ?? 'Unspecified job failure',
        });
        return;

      case 'stalled-active':
        // A PENDING row with an active job has not written started_at yet; leave
        // the processor in charge rather than racing its state transition.
        metrics.increment('rm_queue_jobs_total', { state: 'stalled' });
        summary.skipped += 1;
        return;

      case 'skip':
        summary.skipped += 1;
        return;
    }
  }

  private async handleProcessing(
    row: ScannedRow,
    now: Date,
    summary: SweepSummary,
  ): Promise<void> {
    const observed = await this.observe(row, now);
    switch (observed.kind) {
      case 'missing':
        await this.terminal(row, 'PROCESSING_JOB_MISSING', summary, {
          jobId: row.id,
        });
        return;

      case 'lookup-failed':
        await this.event(row.id, 'SWEEPER_QUEUE_LOOKUP_FAILED', row.status, 1, {
          reason: observed.error,
          source: 'sweeper',
        });
        summary.skipped += 1;
        return;

      case 'completed': {
        const payload = investigationJobPayloadSchema.safeParse(row.request_payload);
        if (!payload.success) {
          await this.terminal(row, 'COMPLETED_RESULT_UNPARSEABLE', summary, {
            validationError: payload.error.message.slice(0, 500),
          });
          return;
        }
        await this.heal(row, observed.job, now, summary);
        return;
      }

      case 'terminal-failed':
        await this.terminal(row, 'TERMINAL_JOB_FAILURE_NOT_STAMPED', summary, {
          jobFailedReason: observed.job.failedReason ?? 'Unspecified job failure',
        });
        return;

      case 'stalled-active': {
        metrics.increment('rm_queue_jobs_total', { state: 'stalled' });
        await this.event(row.id, 'SWEEPER_STALL_DETECTED', row.status, 1, {
          processedOn: observed.job.processedOn ?? null,
          startedAt: row.started_at?.toISOString() ?? null,
          moveToFailedResult: await this.moveToFailed(observed.job),
        });
        await this.terminal(row, 'STALLED_JOB_TIMEOUT', summary, {
          processedOn: observed.job.processedOn ?? null,
          startedAt: row.started_at?.toISOString() ?? null,
        });
        return;
      }

      case 'skip':
        summary.skipped += 1;
        return;
    }
  }

  private async moveToFailed(job: InvestigationJob): Promise<string> {
    try {
      await this.queueCall(
        () => job.moveToFailed(new Error('STALLED_JOB_TIMEOUT'), 'sweeper'),
        `job.moveToFailed(${job.id})`,
      );
      return 'ok';
    } catch (err) {
      return `failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private async recover(
    row: ScannedRow,
    payload: InvestigationJobPayload,
    summary: SweepSummary,
  ): Promise<void> {
    const previous = row.sweeper_recovery_count ?? 0;
    if (previous >= this.config.maxRecoveries) {
      await this.terminal(row, 'SWEEPER_RETRY_LIMIT', summary, {
        recoveryCount: previous,
      });
      return;
    }

    const claimed = await this.prisma.investigation.updateMany({
      where: {
        id: row.id,
        status: 'PENDING',
        sweeper_recovery_count: { lt: this.config.maxRecoveries },
      },
      data: { sweeper_recovery_count: { increment: 1 } },
    });
    if (claimed.count === 0) {
      summary.skipped += 1;
      return;
    }

    const attempt = previous + 1;
    try {
      await this.queueCall(
        () =>
          this.queue.add('investigate', payload, {
            jobId: row.id,
            ...getInvestigationQueueOptions(),
          }),
        `queue.add(${row.id})`,
      );
    } catch (err) {
      await this.event(row.id, 'SWEEPER_RECOVERY_FAILED', row.status, attempt, {
        reason: err instanceof Error ? err.message : String(err),
        source: 'sweeper',
      });
      summary.skipped += 1;
      return;
    }

    await this.event(row.id, 'SWEEPER_RECOVERY', row.status, attempt, {
      healed: false,
      source: 'sweeper',
    });
    summary.recovered += 1;
  }

  private async heal(
    row: ScannedRow,
    job: InvestigationJob,
    now: Date,
    summary: SweepSummary,
  ): Promise<void> {
    const parsed = DecisionSupportTraceV2Schema.safeParse(job.returnvalue);
    if (!parsed.success) {
      await this.terminal(row, 'COMPLETED_RESULT_UNPARSEABLE', summary, {
        parseError: parsed.error.message.slice(0, 500),
      });
      return;
    }

    const startedAt = asDate(job.processedOn, asDate(parsed.data.timestamps.enqueuedAt, now));
    const completedAt = asDate(job.finishedOn, asDate(parsed.data.timestamps.completedAt, now));
    const updated = await this.prisma.investigation.updateMany({
      where: { id: row.id, status: row.status },
      data: {
        status: 'COMPLETED',
        result_summary: parsed.data as unknown as object,
        started_at: startedAt,
        completed_at: completedAt,
      },
    });

    if (updated.count === 0) {
      await this.event(row.id, 'LATE_COMPLETION_AFTER_TERMINAL_FAILURE', 'COMPLETED', 1, {
        previousStatus: row.status,
        source: 'sweeper',
      });
      summary.skipped += 1;
      return;
    }

    await this.event(row.id, 'SWEEPER_RECOVERY', 'COMPLETED', 1, {
      healed: true,
      source: 'sweeper',
    });
    summary.healed += 1;
  }

  private async terminal(
    row: ScannedRow,
    reason: string,
    summary: SweepSummary,
    details: Record<string, unknown>,
  ): Promise<void> {
    const stamped = await stampTerminalFailure(this.prisma, row.id, {
      reason,
      code: reason,
      source: 'sweeper',
      expectedStatuses: [row.status],
      details,
    });
    if (stamped) {
      summary.failed += 1;
      return;
    }
    await this.event(row.id, 'WRITE_SKIPPED_TERMINAL_STATUS', 'FAILED', 1, {
      reason,
      previousStatus: row.status,
      source: 'sweeper',
    });
    summary.skipped += 1;
  }

  private async event(
    investigationId: string,
    eventType: string,
    state: string,
    attempt: number,
    details: Record<string, unknown>,
  ): Promise<void> {
    const key = `${investigationId}:${eventType}:${attempt}`;
    if (this.seenEvents.has(key)) return;
    this.seenEvents.add(key);

    try {
      await this.prisma.investigationEvent.create({
        data: {
          investigationId,
          eventType,
          state,
          attempt,
          details: { source: 'sweeper', ...details } as object,
        },
      });
    } catch (err) {
      console.warn(
        `[Sweeper] Failed to persist ${eventType} for ${investigationId}: ${String(err)}`,
      );
    }
  }
}
