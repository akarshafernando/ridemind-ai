import { UnrecoverableError as BullMQUnrecoverableError } from 'bullmq';

/**
 * Typed wrapper around BullMQ's `UnrecoverableError`.
 *
 * Throwing this inside a BullMQ processor causes BullMQ to skip all remaining
 * retry attempts and immediately move the job to the failed state.
 *
 * Usage inside a processor:
 *   throw new WorkerUnrecoverableError('ML service returned 4xx — bad request payload');
 *
 * The `reason` property is the same as `message` and is surfaced as
 * `failedReason` in the QueueEvents 'failed' event, which the
 * QueueEventsListener then persists to the `investigations` table.
 */
export class WorkerUnrecoverableError extends BullMQUnrecoverableError {
  /** Human-readable explanation stored as `error_message` in the DB. */
  public readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = 'WorkerUnrecoverableError';
    this.reason = reason;
    // Maintain correct prototype chain in transpiled CommonJS output.
    Object.setPrototypeOf(this, WorkerUnrecoverableError.prototype);
  }
}
