import { QueueEvents } from 'bullmq';
import { createLogger, metrics } from '@ridemind/observability';
import { PrismaClient } from '@ridemind/database';
import { stampTerminalFailure } from '../common/terminal-status';

export interface RedisConnection {
  host: string;
  port: number;
  password?: string;
}

/**
 * Listens for **terminal** job failure events on the `investigations` queue
 * via BullMQ's `QueueEvents` stream and stamps the matching database row with
 * `status = FAILED`, `error_message`, and `completed_at`.
 *
 * ## Event semantics (verified against BullMQ 5.x docs)
 *
 * `QueueEvents` subscribes to Redis Streams events published by the BullMQ
 * queue. The `'failed'` event it emits fires **only once per job**, after the
 * job has reached its **terminal failed state** — i.e. either:
 *   - all configured retry attempts have been exhausted, or
 *   - the processor threw an `UnrecoverableError` (bypasses retries entirely).
 *
 * This is distinct from the `Worker` instance's own `'failed'` event, which
 * fires on **every individual attempt** failure (including intermediate ones
 * that will still be retried). The `QueueEventsListener` therefore only ever
 * writes `FAILED` to the database once per job, on the final outcome — no row
 * is prematurely marked failed during retries.
 *
 * ## Fault tolerance
 *
 * If the DB update itself throws (e.g. transient connection error), the error
 * is logged but not re-thrown, so the listener loop is not interrupted. The
 * investigation row may remain in `PROCESSING` in that rare case; the Phase 5
 * stale-row sweeper is the designated recovery path for such situations.
 */
export class QueueEventsListener {
  private readonly queueEvents: QueueEvents;
  private readonly prisma: PrismaClient;
  private readonly logger = createLogger('queue-events');

  constructor(connection: RedisConnection, prisma: PrismaClient) {
    this.prisma = prisma;
    this.queueEvents = new QueueEvents('investigations', { connection });
    this._bindEvents();
  }

  private _bindEvents(): void {
    /**
     * 'failed' fires terminally — after all retries are exhausted OR after an
     * UnrecoverableError is thrown. It does NOT fire for intermediate failures
     * that BullMQ will retry (those are only visible on the Worker instance).
     */
    this.queueEvents.on('failed', async ({ jobId, failedReason }) => {
      metrics.increment('rm_queue_jobs_total', { state: 'failed' });
      const reason = failedReason || 'UNSPECIFIED_JOB_FAILURE';
      this.logger.error('Job reached terminal FAILED state', {
        trace_id: jobId || undefined,
        investigation_id: jobId || undefined,
        job_id: jobId || undefined,
        status: 'failed',
        error_code: stableFailureCode(reason),
      });
      if (!jobId) {
        this.logger.warn('Missing jobId; no DB row to stamp', {
          status: 'skipped',
        });
        return;
      }
      try {
        const stamped = await stampTerminalFailure(this.prisma, jobId, {
          reason,
          source: 'queue-events',
        });
        if (stamped) {
          this.logger.info('DB record stamped FAILED', {
            trace_id: jobId,
            investigation_id: jobId,
            job_id: jobId,
            status: 'failed',
          });
        } else {
          this.logger.warn('DB record was terminal before the failure event', {
            trace_id: jobId,
            investigation_id: jobId,
            job_id: jobId,
            status: 'skipped',
          });
        }
      } catch (err: unknown) {
        // Log but don't rethrow — listener must keep running. The sweeper
        // repairs a row whose terminal write was missed.
        this.logger.error('DB update failed for terminal job', {
          trace_id: jobId,
          investigation_id: jobId,
          job_id: jobId,
          status: 'failed',
          error_code: 'database_update_failed',
        });
      }
    });
  }

  /** Gracefully disconnect from the Redis Streams connection. */
  async close(): Promise<void> {
    await this.queueEvents.close();
  }
}

/** Stable snake_case code for logs; the raw reason stays in error_message. */
function stableFailureCode(reason: string): string {
  const bracketed = reason.match(/\[([A-Z0-9_]+)\]/);
  if (bracketed) return bracketed[1].toLowerCase();
  if (reason.includes('timeout')) return 'timeout';
  if (reason.includes('VALIDATION_ERROR')) return 'validation_error';
  return 'job_failed';
}
