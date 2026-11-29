import { QueueEvents } from 'bullmq';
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
      console.error(
        `[QueueEventsListener] Job ${jobId} reached terminal FAILED state: ${failedReason}`,
      );
      if (!jobId) {
        console.error('[QueueEventsListener] Missing jobId; no DB row to stamp');
        return;
      }
      try {
        const stamped = await stampTerminalFailure(this.prisma, jobId, {
          reason: failedReason || 'UNSPECIFIED_JOB_FAILURE',
          source: 'queue-events',
        });
        if (stamped) {
          console.log(`[QueueEventsListener] DB record ${jobId} stamped FAILED`);
        } else {
          console.warn(
            `[QueueEventsListener] DB record ${jobId} was terminal before the failure event`,
          );
        }
      } catch (err: unknown) {
        // Log but don't rethrow — listener must keep running. The sweeper
        // repairs a row whose terminal write was missed.
        console.error(
          `[QueueEventsListener] DB update failed for job ${jobId}: ${String(err)}`,
        );
      }
    });
  }

  /** Gracefully disconnect from the Redis Streams connection. */
  async close(): Promise<void> {
    await this.queueEvents.close();
  }
}
